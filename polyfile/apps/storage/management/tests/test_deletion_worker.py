import io
import signal
import tempfile
import uuid
from collections.abc import Iterable
from datetime import datetime, timedelta
from io import StringIO
from pathlib import Path
from unittest.mock import MagicMock, patch

from django.conf import settings
from django.core.management import call_command
from django.db import DatabaseError
from django.db.models import QuerySet
from django.db.models.manager import Manager
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils.timezone import now

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.quota.factories import QuotaUsageFactory
from polyfile.apps.quota.models import QuotaUsage
from polyfile.apps.storage.factories import (
    TEST_STORAGE_KEY,
    FsNodeArchiveItemFactory,
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
    TestFsBackend,
    use_storage,
)
from polyfile.apps.storage.management.commands.run_deletion_worker import DeletionWorker
from polyfile.apps.storage.management.strategies import (
    JobStrategyFactory,
    RelationalClaimStrategy,
    SQLiteClaimStrategy,
)
from polyfile.apps.storage.models import (
    FsNode,
    FsNodeDeletionJob,
    PendingObjectDeletion,
)
from polyfile.apps.storage.utils import remove_fs_node
from polyfile.contrib.backends.file_system_backend.backend import FileSystemBackend
from polyfile.contrib.backends.utils import get_storage_path
from polyfile.core.exceptions import FsNodeNotFoundError


def run_worker(**options) -> None:
    """Run the deletion worker exactly once with output captured."""
    call_command(
        "run_deletion_worker",
        "--once",
        stdout=StringIO(),
        stderr=StringIO(),
        **options,
    )


class FailingDeleteBackend(TestFsBackend):
    """Test backend that simulates an unavailable storage during deletion."""

    def delete_many(self, names: Iterable[str]) -> dict[str, bool | Exception]:
        return {name: OSError("storage is unavailable") for name in names}

    def delete(self, name: str) -> None:
        raise OSError("storage is unavailable")


class SuccessfulDeleteBackend(TestFsBackend):
    """Test backend that reports every object as deleted."""

    def delete_many(self, names: Iterable[str]) -> dict[str, bool | Exception]:
        return {name: True for name in names}

    def delete(self, name: str) -> None:
        pass


class JobStrategyTests(TestCase):
    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.user = UserFactory()

    def test_factory_selects_strategy_for_database_engine(self) -> None:
        """Verify that the correct JobStrategy is selected based on the Django database engine."""
        cases = (
            ("django.db.backends.sqlite3", SQLiteClaimStrategy),
            ("django.db.backends.postgresql", RelationalClaimStrategy),
            ("django.db.backends.mysql", RelationalClaimStrategy),
        )
        for engine, expected_class in cases:
            with self.subTest(engine=engine), patch.dict(
                settings.DATABASES["default"], {"ENGINE": engine},
            ):
                self.assertIsInstance(JobStrategyFactory.get_strategy(FsNodeDeletionJob), expected_class)

    def test_relational_claim_uses_skip_locked_and_increments_attempts(self) -> None:
        """Verify that RelationalClaimStrategy uses skip_locked=True and increments the attempts count."""
        job = FsNodeDeletionJob.objects.create(
            owner=self.user,
            root_node_uuid=uuid.uuid4(),
            root_node_name="unused",
            status=FsNodeDeletionJob.Status.PENDING,
        )
        select_for_update_calls = []

        def fake_select_for_update(manager: Manager, *args, **kwargs) -> QuerySet:
            select_for_update_calls.append((args, kwargs))
            return manager.get_queryset()

        with patch.object(Manager, "select_for_update", new=fake_select_for_update):
            claimed = RelationalClaimStrategy(FsNodeDeletionJob).claim_job("test-host:1", lock_timeout=60)

        self.assertIsNotNone(claimed)
        self.assertEqual(claimed.pk, job.pk)
        self.assertEqual(
            select_for_update_calls,
            [((), {"skip_locked": True})],
        )
        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.RUNNING)
        self.assertEqual(job.locked_by, "test-host:1")
        self.assertEqual(job.attempts, 1)
        self.assertIsNotNone(job.locked_until)

    def test_relational_claim_returns_none_for_empty_queue(self) -> None:
        """Verify that RelationalClaimStrategy returns None when no jobs are available."""
        def fake_select_for_update(manager: Manager, *args, **kwargs) -> QuerySet:
            return manager.get_queryset()

        with patch.object(Manager, "select_for_update", new=fake_select_for_update):
            claimed = RelationalClaimStrategy(FsNodeDeletionJob).claim_job("test-host:1", lock_timeout=60)

        self.assertIsNone(claimed)

    def test_sqlite_claim_returns_none_when_update_fails(self) -> None:
        """Verify that SQLiteClaimStrategy returns None if another worker claimed the job first (race condition)."""
        strategy = SQLiteClaimStrategy(FsNodeDeletionJob)

        # Mock the filter method of FsNodeDeletionJob.objects.filter
        # We want the first call (to get job_id) to return a mock that has a 'first' method returning a dict.
        # The second call (to update) should return a mock where 'update' returns 0.

        with patch("polyfile.apps.storage.models.FsNodeDeletionJob.objects.filter") as mock_filter:
            # Mock for the first filter call (job_id = ...first())
            mock_job_id_queryset = MagicMock()
            mock_job_id_queryset.order_by.return_value.values.return_value.first.return_value = {"id": 1}

            # Mock for the second filter call (update(...))
            mock_update_queryset = MagicMock()
            mock_update_queryset.update.return_value = 0

            mock_filter.side_effect = [mock_job_id_queryset, mock_update_queryset]

            claimed = strategy.claim_job("test-host:1", 60)
            self.assertIsNone(claimed)


class DeletionWorkerClaimTests(TestCase):
    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.user = UserFactory()

    def _create_job(
        self, status: FsNodeDeletionJob.Status = FsNodeDeletionJob.Status.PENDING, **kwargs,
    ) -> FsNodeDeletionJob:
        return FsNodeDeletionJob.objects.create(
            owner=self.user,
            root_node_uuid=uuid.uuid4(),
            root_node_name="unused",
            status=status,
            **kwargs,
        )

    def test_claim_marks_pending_job_running(self) -> None:
        job = self._create_job()

        claimed = DeletionWorker()._claim_job("test-host:1")

        self.assertIsNotNone(claimed)
        self.assertEqual(claimed.pk, job.pk)
        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.RUNNING)
        self.assertEqual(job.locked_by, "test-host:1")

    def test_claim_increments_attempts(self) -> None:
        """Every claim must count as an attempt so that the retry limit can work."""
        job = self._create_job()

        DeletionWorker()._claim_job("test-host:1")

        job.refresh_from_db()
        self.assertEqual(job.attempts, 1)

    def test_claim_does_not_claim_already_running_job(self) -> None:
        self._create_job(status=FsNodeDeletionJob.Status.RUNNING, locked_by="other")

        claimed = DeletionWorker()._claim_job("test-host:1")

        self.assertIsNone(claimed)

    def test_claim_ignores_finished_and_cancelled_jobs(self) -> None:
        for status in (
            FsNodeDeletionJob.Status.DONE,
            FsNodeDeletionJob.Status.FAILED,
            FsNodeDeletionJob.Status.TIMEOUT,
            FsNodeDeletionJob.Status.CANCELLED,
        ):
            with self.subTest(status=status):
                self._create_job(status=status)

        claimed = DeletionWorker()._claim_job("test-host:1")

        self.assertIsNone(claimed)

    def test_claim_returns_none_for_empty_queue(self) -> None:
        claimed = DeletionWorker()._claim_job("test-host:1")

        self.assertIsNone(claimed)

    def test_claim_ignores_job_scheduled_in_the_future(self) -> None:
        job = self._create_job()
        job.scheduled_at = now() + timedelta(minutes=5)
        job.save(update_fields=("scheduled_at",))

        claimed = DeletionWorker()._claim_job("test-host:1")

        self.assertIsNone(claimed)

    def test_claim_takes_the_oldest_pending_job(self) -> None:
        old_job = self._create_job()
        old_job.scheduled_at = now() - timedelta(minutes=10)
        old_job.save(update_fields=("scheduled_at",))
        new_job = self._create_job()
        new_job.scheduled_at = now()
        new_job.save(update_fields=("scheduled_at",))

        claimed = DeletionWorker()._claim_job("test-host:1")

        self.assertIsNotNone(claimed)
        self.assertEqual(claimed.pk, old_job.pk)

    def test_second_worker_does_not_claim_the_same_job(self) -> None:
        job = self._create_job()
        first_worker = DeletionWorker()
        second_worker = DeletionWorker()

        first_claim = first_worker._claim_job("test-host:1")
        second_claim = second_worker._claim_job("test-host:2")

        self.assertIsNotNone(first_claim)
        self.assertIsNone(second_claim)
        job.refresh_from_db()
        self.assertEqual(job.locked_by, "test-host:1")

    def test_claim_increments_attempts_on_each_claim(self) -> None:
        """Repeated claims must accumulate attempts, otherwise max_attempts is never reached."""
        job = self._create_job()
        worker = DeletionWorker()

        worker._claim_job("test-host:1")
        FsNodeDeletionJob.objects.filter(pk=job.pk).update(
            status=FsNodeDeletionJob.Status.PENDING,
        )
        worker._claim_job("test-host:1")

        job.refresh_from_db()
        self.assertEqual(job.attempts, 2)

    def test_claim_sets_lock_expiry(self) -> None:
        """A claimed job must get a lock deadline so it can be recovered after a crash."""
        self._create_job()

        claimed = DeletionWorker()._claim_job("test-host:1")

        self.assertIsNotNone(claimed)
        self.assertIsNotNone(claimed.locked_until)

    def test_worker_once_exits_when_queue_is_empty(self) -> None:
        run_worker()

        self.assertEqual(FsNodeDeletionJob.objects.count(), 0)

    def test_worker_once_processes_only_one_job(self) -> None:
        first_job = self._create_job()
        second_job = self._create_job()

        run_worker()

        first_job.refresh_from_db()
        second_job.refresh_from_db()
        self.assertEqual(first_job.status, FsNodeDeletionJob.Status.DONE)
        self.assertEqual(second_job.status, FsNodeDeletionJob.Status.PENDING)


class DeletionWorkerReanimationTests(TestCase):
    lock_timeout = 300

    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.user = UserFactory()

    def _create_running_job(
        self, *, locked_until: datetime, attempts: int = 1, **kwargs,
    ) -> FsNodeDeletionJob:
        return FsNodeDeletionJob.objects.create(
            owner=self.user,
            root_node_uuid=uuid.uuid4(),
            root_node_name="unused",
            status=FsNodeDeletionJob.Status.RUNNING,
            locked_by="dead-host:1",
            locked_until=locked_until,
            attempts=attempts,
            **kwargs,
        )

    def test_stale_running_job_is_returned_to_pending(self) -> None:
        job = self._create_running_job(
            locked_until=now() - timedelta(seconds=self.lock_timeout + 1),
        )

        DeletionWorker(lock_timeout=self.lock_timeout)._reanimate_stale_jobs()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.PENDING)
        self.assertIsNone(job.locked_until)
        self.assertEqual(job.locked_by, "")
        self.assertEqual(job.attempts, 1)

    def test_stale_running_job_preserves_progress_counters(self) -> None:
        job = self._create_running_job(
            locked_until=now() - timedelta(seconds=self.lock_timeout + 1),
            processed_nodes=7,
        )

        DeletionWorker(lock_timeout=self.lock_timeout)._reanimate_stale_jobs()

        job.refresh_from_db()
        self.assertEqual(job.processed_nodes, 7)

    def test_stale_running_job_at_attempt_limit_becomes_timeout(self) -> None:
        job = self._create_running_job(
            locked_until=now() - timedelta(seconds=self.lock_timeout + 1),
            attempts=5,
        )

        DeletionWorker(max_attempts=5, lock_timeout=self.lock_timeout)._reanimate_stale_jobs()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.TIMEOUT)
        self.assertIsNotNone(job.finished_at)

    def test_locked_running_job_is_not_reanimated(self) -> None:
        job = self._create_running_job(
            locked_until=now() + timedelta(seconds=60),
        )

        DeletionWorker()._reanimate_stale_jobs()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.RUNNING)
        self.assertEqual(job.locked_by, "dead-host:1")

    def test_finished_and_cancelled_jobs_are_not_reanimated(self) -> None:
        stale_lock = now() - timedelta(seconds=self.lock_timeout + 1)
        jobs = {}
        for status in (
            FsNodeDeletionJob.Status.PENDING,
            FsNodeDeletionJob.Status.DONE,
            FsNodeDeletionJob.Status.FAILED,
            FsNodeDeletionJob.Status.TIMEOUT,
            FsNodeDeletionJob.Status.CANCELLED,
        ):
            jobs[status] = FsNodeDeletionJob.objects.create(
                owner=self.user,
                root_node_uuid=uuid.uuid4(),
                root_node_name="unused",
                status=status,
                locked_until=stale_lock,
                attempts=1,
            )

        DeletionWorker()._reanimate_stale_jobs()

        for status, job in jobs.items():
            with self.subTest(status=status):
                job.refresh_from_db()
                self.assertEqual(job.status, status)

    def test_worker_recovers_and_processes_a_stale_job(self) -> None:
        root = FsNodeDirectoryFactory(name="root", owner=self.user)
        FsNodeFileFactory(
            name="file.txt", owner=self.user, parent=root, size=3,
        )
        job = remove_fs_node(self.user, root.pk)
        FsNodeDeletionJob.objects.filter(pk=job.pk).update(
            status=FsNodeDeletionJob.Status.RUNNING,
            locked_by="dead-host:1",
            locked_until=now() - timedelta(seconds=self.lock_timeout + 1),
            attempts=1,
        )

        run_worker(lock_timeout=self.lock_timeout, max_attempts=5)

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.DONE)
        self.assertEqual(FsNode.objects.filter(deletion_job=job).count(), 0)

    def test_worker_does_not_revive_a_job_that_exhausted_attempts(self) -> None:
        root = FsNodeDirectoryFactory(name="root", owner=self.user)
        FsNodeFileFactory(
            name="file.txt", owner=self.user, parent=root, size=3,
        )
        job = remove_fs_node(self.user, root.pk)
        FsNodeDeletionJob.objects.filter(pk=job.pk).update(
            status=FsNodeDeletionJob.Status.RUNNING,
            locked_by="dead-host:1",
            locked_until=now() - timedelta(seconds=self.lock_timeout + 1),
            attempts=5,
        )

        run_worker(lock_timeout=self.lock_timeout, max_attempts=5)

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.TIMEOUT)
        self.assertTrue(FsNode.objects.filter(deletion_job=job).exists())

    def test_expired_lock_is_reanimated_immediately(self) -> None:
        """The lock deadline is the moment the job becomes stale, not the lock timeout after it."""
        job = self._create_running_job(
            locked_until=now() - timedelta(seconds=1),
        )

        DeletionWorker(max_attempts=5, lock_timeout=self.lock_timeout)._reanimate_stale_jobs()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.PENDING)

    def test_running_job_without_lock_deadline_is_reanimated(self) -> None:
        """The SQLite claim strategy stores no lock deadline; such jobs must still be recoverable."""
        job = self._create_running_job(locked_until=None)

        DeletionWorker()._reanimate_stale_jobs()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.PENDING)


class DeletionWorkerLeaseHeartbeatTests(TestCase):
    """A batch slower than lock_timeout must not be reanimated and stolen mid-processing."""

    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.user = UserFactory()
        root = FsNodeDirectoryFactory(name="root", owner=self.user)
        for index in range(3):
            FsNodeFileFactory(
                name=f"file{index}.txt",
                object_key=f"file{index}.txt",
                owner=self.user,
                parent=root,
                size=1,
            )
        self.job = remove_fs_node(self.user, root.pk)

    def test_lease_is_renewed_before_every_batch(self) -> None:
        """Each batch starts from a freshly renewed lease, even for old ones."""
        stale = now() - timedelta(hours=2)
        self.job.locked_until = stale  # simulate an about-to-expire lease

        original_delete = DeletionWorker._delete_file_nodes
        recorded = []

        def fake_delete(file_nodes: list[FsNode]) -> None:
            recorded.append(self.job.locked_until)
            original_delete(file_nodes)

        with patch.object(DeletionWorker, "_delete_file_nodes", staticmethod(fake_delete)):
            # The job finishes as DONE inside _process_job, so the command's
            # "Job ... completed" stdout line would leak to the console.
            worker = DeletionWorker(stdout=StringIO(), lock_timeout=60)
            worker._process_job(self.job, batch_size=1)

        self.assertEqual(len(recorded), 3)
        # A value at or older than the seed means its batch never renewed it.
        for value in recorded:
            self.assertGreater(value, stale)
        self.job.refresh_from_db()
        self.assertEqual(self.job.status, FsNodeDeletionJob.Status.DONE)


class DeletionWorkerProcessingTests(TestCase):
    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.user = UserFactory()
        self.root = FsNodeDirectoryFactory(name="root", owner=self.user)
        self.subdir = FsNodeDirectoryFactory(
            name="sub", owner=self.user, parent=self.root,
        )
        self.file1 = FsNodeFileFactory(
            name="f1.txt", owner=self.user, parent=self.root, size=10,
        )
        self.file2 = FsNodeFileFactory(
            name="f2.txt", owner=self.user, parent=self.subdir, size=20,
        )
        self.empty_dir = FsNodeDirectoryFactory(
            name="empty", owner=self.user, parent=self.subdir,
        )

    def test_deletes_the_whole_subtree_and_completes_the_job(self) -> None:
        job = remove_fs_node(self.user, self.root.pk)
        self.assertEqual(FsNode.objects.count(), 5)

        run_worker()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.DONE)
        self.assertIsNotNone(job.finished_at)
        self.assertIsNone(job.locked_until)
        self.assertEqual(FsNode.objects.filter(deletion_job=job).count(), 0)
        self.assertEqual(FsNode.objects.count(), 0)
        self.assertEqual(FsNode.active.count(), 0)

    def test_processed_nodes_match_the_subtree(self) -> None:
        job = remove_fs_node(self.user, self.root.pk)

        run_worker()

        job.refresh_from_db()
        self.assertEqual(job.processed_nodes, job.total_nodes)
        self.assertEqual(job.processed_nodes, 5)

    def test_deletes_a_deep_directory_chain(self) -> None:
        parent = self.root
        for index in range(10):
            parent = FsNodeDirectoryFactory(
                name=f"level-{index}",
                owner=self.user,
                parent=parent,
            )
        FsNodeFileFactory(
            name="deep.txt", owner=self.user, parent=parent, size=1,
        )
        job = remove_fs_node(self.user, self.root.pk)

        run_worker()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.DONE)
        self.assertEqual(FsNode.objects.filter(deletion_job=job).count(), 0)

    def test_small_batch_size_still_removes_every_node(self) -> None:
        for index in range(20):
            FsNodeFileFactory(
                name=f"bulk-{index}.txt",
                owner=self.user,
                parent=self.subdir,
                size=index,
            )
        job = remove_fs_node(self.user, self.root.pk)

        run_worker(batch_size=3)

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.DONE)
        self.assertEqual(FsNode.objects.filter(deletion_job=job).count(), 0)
        self.assertEqual(job.processed_nodes, job.total_nodes)

    def test_worker_does_not_delete_active_nodes_outside_the_job(self) -> None:
        active_dir = FsNodeDirectoryFactory(
            name="keep", owner=self.user,
        )
        active_file = FsNodeFileFactory(
            name="keep.txt", owner=self.user, parent=active_dir, size=5,
        )
        job = remove_fs_node(self.user, self.root.pk)

        run_worker()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.DONE)
        active_dir.refresh_from_db()
        active_file.refresh_from_db()
        self.assertIsNone(active_dir.deleted_at)
        self.assertIsNone(active_file.deleted_at)

    def test_worker_once_leaves_other_pending_jobs_untouched(self) -> None:
        """Verify that the 'once' worker only affects what it's supposed to and leaves other pending jobs untouched."""
        first_job = remove_fs_node(self.user, self.root.pk)
        keep_dir = FsNodeDirectoryFactory(
            name="keep", owner=self.user,
        )
        keep_file = FsNodeFileFactory(
            name="keep.txt", owner=self.user, parent=keep_dir, size=5,
        )
        second_job = remove_fs_node(self.user, keep_dir.pk)
        FsNodeDeletionJob.objects.filter(pk=second_job.pk).update(
            scheduled_at=now() + timedelta(minutes=5),
        )

        run_worker()

        first_job.refresh_from_db()
        second_job.refresh_from_db()
        self.assertEqual(first_job.status, FsNodeDeletionJob.Status.DONE)
        self.assertEqual(second_job.status, FsNodeDeletionJob.Status.PENDING)
        self.assertTrue(FsNode.objects.filter(pk=keep_file.pk).exists())
        keep_dir.refresh_from_db()
        self.assertIsNotNone(keep_dir.deleted_at)

    def test_empty_job_is_completed(self) -> None:
        """Verify handling of jobs with no nodes."""
        with self.assertRaises(FsNodeNotFoundError):
            remove_fs_node(self.user, uuid.uuid4())

    def test_job_is_failed_when_attempt_limit_is_already_exceeded(self) -> None:
        """Verify failure when max attempts reached."""
        job = remove_fs_node(self.user, self.root.pk)
        FsNodeDeletionJob.objects.filter(pk=job.pk).update(attempts=5)

        run_worker(max_attempts=1)

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.FAILED)
        self.assertIn("Max attempts exceeded", job.last_error)
        self.assertTrue(FsNode.objects.filter(deletion_job=job).exists())

    def test_unexpected_exception_marks_the_job_failed(self) -> None:
        """Verify exception handling during processing."""
        job = remove_fs_node(self.user, self.root.pk)

        with patch.object(DeletionWorker, "_process_job", side_effect=RuntimeError("boom")):
            run_worker()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.FAILED)
        self.assertIn("boom", job.last_error)
        self.assertIsNotNone(job.finished_at)
        self.assertIsNone(job.locked_until)

    def test_database_error_returns_job_to_pending_for_retry(self) -> None:
        """A database error during processing should allow retry instead of failing permanently."""
        job = remove_fs_node(self.user, self.root.pk)

        with patch.object(DeletionWorker, "_process_job", side_effect=DatabaseError("db down")):
            run_worker()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.PENDING)
        self.assertIn("db down", job.last_error)

    def test_database_error_becomes_timeout_after_max_attempts(self) -> None:
        """A database error should eventually time out if retries are exhausted."""
        job = remove_fs_node(self.user, self.root.pk)
        FsNodeDeletionJob.objects.filter(pk=job.pk).update(attempts=5)

        with patch.object(DeletionWorker, "_process_job", side_effect=DatabaseError("db down")):
            run_worker(max_attempts=5)

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.TIMEOUT)
        self.assertIn("db down", job.last_error)
        self.assertIsNotNone(job.finished_at)

    def test_completed_job_is_not_processed_again(self) -> None:
        """Verify idempotency of processing."""
        job = remove_fs_node(self.user, self.root.pk)
        run_worker()
        FsNodeDeletionJob.objects.filter(pk=job.pk).update(
            status=FsNodeDeletionJob.Status.PENDING,
            attempts=0,
        )

        run_worker()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.DONE)
        self.assertEqual(job.processed_nodes, 5)

    def test_deletion_job_status_endpoint_reports_worker_result(self) -> None:
        """Verify API response for job status."""
        job = remove_fs_node(self.user, self.root.pk)
        self.client.force_login(self.user)

        run_worker()

        response = self.client.get(
            reverse("fs_node_deletion_job", kwargs={"job_id": job.pk}),
        )
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["job_id"], str(job.pk))
        self.assertEqual(data["status"], FsNodeDeletionJob.Status.DONE)
        self.assertEqual(data["processed_nodes"], 5)
        self.assertIsNotNone(data["finished_at"])


class DeletionWorkerQuotaReleaseTests(TestCase):
    """Quota must be released only for the rows a batch actually deleted."""

    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.user = UserFactory()

    @override_settings(POLYFILE_QUOTA_ENABLED=True)
    def test_stolen_batch_releases_nothing(self) -> None:
        """Rows another worker already deleted must not release quota a second time."""
        file_node = FsNodeFileFactory(name="f.txt", owner=self.user, size=30)
        QuotaUsageFactory(user=self.user, used_bytes=50, used_nodes=2)

        # Simulate a stolen batch: the row is gone before _delete_file_nodes runs.
        FsNode.objects.filter(pk=file_node.pk).delete()

        DeletionWorker._delete_file_nodes([file_node])

        usage = QuotaUsage.objects.get(user=self.user)
        self.assertEqual(usage.used_bytes, 50)
        self.assertEqual(usage.used_nodes, 2)

    @override_settings(POLYFILE_QUOTA_ENABLED=True)
    def test_full_subtree_releases_exactly_what_was_deleted(self) -> None:
        """End-to-end: bytes and node slots drop by the subtree's real totals."""
        root = FsNodeDirectoryFactory(name="root", owner=self.user)
        FsNodeFileFactory(name="f1.txt", owner=self.user, parent=root, size=30)
        FsNodeFileFactory(name="f2.txt", owner=self.user, parent=root, size=20)

        remove_fs_node(self.user, root.pk)
        QuotaUsageFactory(user=self.user, used_bytes=80, used_nodes=4)

        run_worker()

        usage = QuotaUsage.objects.get(user=self.user)
        self.assertEqual(usage.used_bytes, 30)
        self.assertEqual(usage.used_nodes, 1)


class DeletionWorkerProgressTests(TestCase):
    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.user = UserFactory()
        self.root = FsNodeDirectoryFactory(name="root", owner=self.user)
        self.file1 = FsNodeFileFactory(
            name="f1.txt", owner=self.user, parent=self.root, size=11,
        )
        self.file2 = FsNodeFileFactory(
            name="f2.txt", owner=self.user, parent=self.root, size=31,
        )

    def test_worker_calculates_total_nodes_when_job_has_no_totals(self) -> None:
        """Verify total node calculation if the counter was not filled in advance."""
        job = remove_fs_node(self.user, self.root.pk)
        FsNodeDeletionJob.objects.filter(pk=job.pk).update(total_nodes=0)

        run_worker()

        job.refresh_from_db()
        self.assertEqual(job.total_nodes, 3)
        self.assertEqual(job.processed_nodes, 3)

    def test_directory_only_job_has_node_progress(self) -> None:
        """Verify node progress for an empty directory."""
        empty_dir = FsNodeDirectoryFactory(
            name="empty", owner=self.user, parent=self.root,
        )
        job = remove_fs_node(self.user, empty_dir.pk)

        run_worker()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.DONE)
        self.assertEqual(job.total_nodes, 1)
        self.assertEqual(job.processed_nodes, 1)


class DeletionWorkerStorageTests(TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.storage = self.enterContext(
            use_storage(self.temp_dir.name, backend=get_storage_path(FileSystemBackend))
        )
        self.user = UserFactory()
        self.root = FsNodeDirectoryFactory(name="root", owner=self.user)

    def _create_file_node(
        self, name: str, content: bytes, parent: FsNode | None = None,
    ) -> FsNode:
        path = Path(self.temp_dir.name, name)
        path.write_bytes(content)
        return FsNodeFileFactory(
            name=name,
            object_key=name,
            owner=self.user,
            parent=parent or self.root,
            size=len(content),
        )

    def test_worker_removes_physical_files_from_storage(self) -> None:
        """Verify physical file deletion."""
        file1 = self._create_file_node("f1.txt", b"first")
        file2 = self._create_file_node("f2.txt", b"second")
        job = remove_fs_node(self.user, self.root.pk)

        run_worker()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.DONE)
        self.assertFalse(Path(self.temp_dir.name, "f1.txt").exists())
        self.assertFalse(Path(self.temp_dir.name, "f2.txt").exists())
        self.assertFalse(FsNode.objects.filter(pk__in=[file1.pk, file2.pk]).exists())

    def test_missing_physical_file_does_not_block_deletion(self) -> None:
        """Verify missing file handling."""
        node = FsNodeFileFactory(
            name="already-gone.txt",
            object_key="already-gone.txt",
            owner=self.user,
            parent=self.root,
            size=4,
        )
        job = remove_fs_node(self.user, self.root.pk)

        run_worker()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.DONE)
        self.assertFalse(FsNode.objects.filter(pk=node.pk).exists())


class DeletionWorkerStorageFailureTests(TestCase):
    def setUp(self) -> None:
        self.storage = self.enterContext(
            use_storage(
                tempfile.mkdtemp(),
                backend=get_storage_path(FailingDeleteBackend),
            ),
        )
        self.user = UserFactory()
        self.root = FsNodeDirectoryFactory(name="root", owner=self.user)

    def test_storage_failure_keeps_outbox_for_retry(self) -> None:
        """A failed storage delete leaves an outbox row, not an orphan object."""
        node = FsNodeFileFactory(
            name="stuck.txt",
            object_key="stuck.txt",
            owner=self.user,
            parent=self.root,
            size=5,
        )
        job = remove_fs_node(self.user, self.root.pk)

        run_worker()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.DONE)
        self.assertFalse(FsNode.objects.filter(pk=node.pk).exists())

        outbox = PendingObjectDeletion.objects.get(
            storage_key=self.storage,
            object_key="stuck.txt",
        )
        self.assertEqual(outbox.attempts, 1)
        self.assertIn("storage is unavailable", outbox.last_error)

    def test_storage_failure_does_not_block_healthy_storage_nodes(self) -> None:
        """Files from healthy storage are removed even if another storage fails."""
        healthy_storage = "healthy"
        self.enterContext(
            override_settings(
                STORAGE_BACKENDS={
                    **settings.STORAGE_BACKENDS,
                    healthy_storage: {
                        "BACKEND": get_storage_path(FileSystemBackend),
                        "OPTIONS": {"location": tempfile.mkdtemp(), "upload_to": ""},
                    },
                },
            ),
        )
        FsNodeFileFactory(
            name="healthy.txt",
            object_key="healthy.txt",
            owner=self.user,
            storage_key=healthy_storage,
            parent=self.root,
            size=5,
        )
        stuck_file = FsNodeFileFactory(
            name="stuck.txt",
            object_key="stuck.txt",
            owner=self.user,
            parent=self.root,
            size=5,
        )
        job = remove_fs_node(self.user, self.root.pk)

        run_worker()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.DONE)
        self.assertFalse(FsNode.objects.filter(name="healthy.txt", deletion_job=job).exists())
        self.assertFalse(FsNode.objects.filter(pk=stuck_file.pk).exists())
        self.assertFalse(
            PendingObjectDeletion.objects.filter(
                storage_key=healthy_storage,
                object_key="healthy.txt",
            ).exists()
        )
        self.assertTrue(
            PendingObjectDeletion.objects.filter(
                storage_key=self.storage,
                object_key="stuck.txt",
            ).exists()
        )


class DeletionWorkerProtectionTests(TestCase):
    """Deletion must back off while an archive manifest still references a node."""

    def setUp(self) -> None:
        self.storage = self.enterContext(
            use_storage(
                tempfile.mkdtemp(),
                backend=get_storage_path(SuccessfulDeleteBackend),
            ),
        )
        self.user = UserFactory()
        self.root = FsNodeDirectoryFactory(name="root", owner=self.user)
        self.file = FsNodeFileFactory(
            name="protected.txt",
            object_key="protected.txt",
            owner=self.user,
            parent=self.root,
            size=5,
        )
        self.item = FsNodeArchiveItemFactory(node=self.file)

    def test_protected_file_reschedules_job_without_touching_rows_or_outbox(self) -> None:
        job = remove_fs_node(self.user, self.root.pk)

        run_worker()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.PENDING)
        self.assertEqual(job.attempts, 0)
        self.assertGreater(job.scheduled_at, now())
        self.assertIsNone(job.locked_until)
        self.assertIn("FsNodeArchiveItem.node", job.last_error)
        self.assertTrue(FsNode.objects.filter(pk=self.file.pk).exists())
        self.assertFalse(PendingObjectDeletion.objects.exists())

    def test_job_completes_after_protection_is_removed(self) -> None:
        job = remove_fs_node(self.user, self.root.pk)
        run_worker()
        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.PENDING)

        self.item.delete()
        FsNodeDeletionJob.objects.filter(pk=job.pk).update(
            scheduled_at=now() - timedelta(seconds=1),
        )

        run_worker()

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.DONE)
        self.assertFalse(FsNode.objects.filter(pk=self.file.pk).exists())
        self.assertFalse(PendingObjectDeletion.objects.exists())


class DeletionWorkerOutboxTests(TestCase):
    """The outbox must be drained independently from deletion jobs."""

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.storage = self.enterContext(
            use_storage(self.temp_dir.name, backend=get_storage_path(FileSystemBackend)),
        )

    def test_outbox_is_drained_without_a_deletion_job(self) -> None:
        Path(self.temp_dir.name, "orphan.txt").write_bytes(b"orphan")
        PendingObjectDeletion.objects.create(
            storage_key=self.storage,
            object_key="orphan.txt",
        )

        run_worker()

        self.assertFalse(Path(self.temp_dir.name, "orphan.txt").exists())
        self.assertFalse(PendingObjectDeletion.objects.exists())

    def test_missing_object_is_treated_as_success(self) -> None:
        PendingObjectDeletion.objects.create(
            storage_key=self.storage,
            object_key="missing.txt",
        )

        run_worker()

        self.assertFalse(PendingObjectDeletion.objects.exists())

    def test_failed_outbox_entry_is_retried_on_next_run(self) -> None:
        failing_storage = "failing"
        self.enterContext(
            override_settings(
                STORAGE_BACKENDS={
                    **settings.STORAGE_BACKENDS,
                    failing_storage: {
                        "BACKEND": get_storage_path(FailingDeleteBackend),
                        "OPTIONS": {},
                    },
                },
            ),
        )
        PendingObjectDeletion.objects.create(
            storage_key=failing_storage,
            object_key="stuck.txt",
        )

        run_worker()

        outbox = PendingObjectDeletion.objects.get(object_key="stuck.txt")
        self.assertEqual(outbox.attempts, 1)
        self.assertIn("storage is unavailable", outbox.last_error)

        run_worker()

        outbox.refresh_from_db()
        self.assertEqual(outbox.attempts, 2)

    def test_outbox_entry_is_parked_after_max_attempts(self) -> None:
        """An entry at the retry cap leaves the drain queue instead of looping forever."""
        failing_storage = "failing"
        self.enterContext(
            override_settings(
                STORAGE_BACKENDS={
                    **settings.STORAGE_BACKENDS,
                    failing_storage: {
                        "BACKEND": get_storage_path(FailingDeleteBackend),
                        "OPTIONS": {},
                    },
                },
            ),
        )
        PendingObjectDeletion.objects.create(
            storage_key=failing_storage,
            object_key="stuck.txt",
            attempts=49,
        )

        stdout = StringIO()
        call_command(
            "run_deletion_worker",
            "--once",
            stdout=stdout,
            stderr=StringIO(),
            outbox_max_attempts=50,
        )

        outbox = PendingObjectDeletion.objects.get(object_key="stuck.txt")
        self.assertEqual(outbox.attempts, 50)
        self.assertIn("parked", stdout.getvalue())
        self.assertIn("stuck.txt", stdout.getvalue())

        # A parked entry is excluded from later drains and never retried.
        call_command(
            "run_deletion_worker",
            "--once",
            stdout=StringIO(),
            stderr=StringIO(),
            outbox_max_attempts=50,
        )
        outbox.refresh_from_db()
        self.assertEqual(outbox.attempts, 50)


class DeletionWorkerTinyBatchTests(TestCase):
    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.user = UserFactory()
        self.root = FsNodeDirectoryFactory(name="root", owner=self.user)

    def test_tiny_batch_can_finish_a_deep_chain(self) -> None:
        """
        Verify tiny batch processing for deep chains.

        Leaf directories must be found even if the first batch contains only non-leaves.
        """
        parent = self.root
        for index in range(4):
            parent = FsNodeDirectoryFactory(
                name=f"level-{index}",
                owner=self.user,
                parent=parent,
            )
        FsNodeFileFactory(
            name="deep.txt", owner=self.user, parent=parent, size=1,
        )
        job = remove_fs_node(self.user, self.root.pk)

        run_worker(batch_size=1)

        job.refresh_from_db()
        self.assertEqual(job.status, FsNodeDeletionJob.Status.DONE)
        self.assertEqual(FsNode.objects.filter(deletion_job=job).count(), 0)


class TestDeletionWorkerSignals(TestCase):
    """
    Test suite for the DeletionWorker's signal handling logic.

    These tests verify that the worker correctly handles OS signals (like SIGINT and SIGTERM)
    for graceful shutdown, ensuring that the keep_running flag is set correctly and
    that force exits are triggered when appropriate.
    """

    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.user = UserFactory()
        self.stream = io.StringIO()
        self.worker = DeletionWorker(stdout=self.stream, stderr=self.stream)

    def test_handle_signal_sets_keep_running_false(self) -> None:
        """Verify that receiving a signal sets keep_running to False."""
        self.worker.keep_running = True
        self.worker._handle_signal(signal.SIGINT, None)
        self.assertFalse(self.worker.keep_running)
        self.assertEqual(self.stream.getvalue(), "\nReceived signal 2. Setting exit flag...\n")

    def test_handle_signal_force_exit(self) -> None:
        """Verify that receiving a signal when keep_running is already False calls os._exit(1)."""
        self.worker.keep_running = False
        with patch("os._exit") as mock_exit:
            self.worker._handle_signal(signal.SIGINT, None)
            mock_exit.assert_called_once_with(1)
        self.assertEqual(self.stream.getvalue(), "\nForce exiting immediately...\n")
