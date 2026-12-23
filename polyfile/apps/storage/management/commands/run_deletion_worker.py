"""
Background worker for recursive deletion of FsNode subtrees.

This module provides a management command that processes `FsNodeDeletionJob`
objects. It handles the heavy lifting of deleting files and directories
recursively by prioritizing file deletion first, then iteratively removing
empty directories.

Deletion is row-first: database rows are removed together with an outbox
record for every physical object. The outbox is drained after commit, so a
crash between the DB and storage cannot leave an object without a retry key.

Key features:
- Stale job reanimation: handled by the shared ``WorkerBase`` polling loop.
- Concurrency safe: jobs are claimed via `select_for_update(skip_locked=True)`
  on relational databases (see `management/strategies.py`).
- Lease heartbeat: The job lease is renewed on every batch, so a batch slower
  than ``lock_timeout`` cannot be reanimated and stolen mid-processing.
- Batch processing: Deletes nodes in chunks to optimize performance and resource usage.
- Archive protection: `FsNodeArchiveItem` uses `PROTECT`; a protected batch is
  rolled back and the job is rescheduled instead of failing terminally.
- Outbox retry cap: Physical-object deletions are retried up to
  ``--outbox-max-attempts``; beyond that an outbox entry is parked (left out of
  the drain queue) so a permanently broken object cannot loop forever.

The polling skeleton (signal handling, job claiming, stale-job recovery) lives
in `management/worker_base.py` and `management/strategies.py`; this module only
contains the deletion domain logic.
"""

import argparse
import time
from collections import defaultdict
from datetime import timedelta

from django.db import DatabaseError, models, transaction
from django.db.models.deletion import ProtectedError
from django.utils.timezone import now

from polyfile.apps.quota import services as quota_services
from polyfile.apps.storage.handler import fs_storages
from polyfile.apps.storage.management.worker_base import WorkerBase
from polyfile.apps.storage.models import (
    FsNode,
    FsNodeDeletionJob,
    PendingObjectDeletion,
)
from polyfile.apps.storage.trash_service import (
    enqueue_expired_trash_purges,
    reap_trash_scaffolding,
)


class DeletionWorker(WorkerBase):
    """
    Management command to run the deletion worker.

    This command continuously polls for `FsNodeDeletionJob` entries.
    It ensures that deletions are performed in a "leaf-first" manner:
    1. All file nodes associated with a job are deleted first.
    2. Empty directories (those with no children) are deleted in subsequent passes.

    This approach avoids deep recursion and allows for stable batching
    and error handling during large-scale deletions.
    """
    help = "Run background worker for recursive deletion of FsNode subtrees"

    JOB_MODEL = FsNodeDeletionJob
    STALE_FAILED_STATUS = FsNodeDeletionJob.Status.TIMEOUT
    WORKER_LABEL = "deletion"

    PROTECTED_RETRY_DELAY = timedelta(seconds=60)

    def __init__(
        self,
        *args,
        lock_timeout: int = 300,
        max_attempts: int = 10,
        outbox_max_attempts: int = 50,
        **kwargs,
    ) -> None:
        super().__init__(*args, lock_timeout=lock_timeout, max_attempts=max_attempts, **kwargs)
        # Generous enough to ride out transient storage outages given the
        # worker's polling cadence; dead objects stop looping once parked and
        # wait for manual triage (the admin changelist allows editing attempts).
        self.outbox_max_attempts: int = outbox_max_attempts
        # Throttle for the trash sweep; set to 0 to disable it.
        self.trash_sweep_interval: int = 300
        self._last_trash_sweep: float = 0.0

    def add_arguments(self, parser: argparse.ArgumentParser) -> None:
        """Add command-line arguments to the parser."""
        super().add_arguments(parser)
        parser.add_argument("--batch-size", type=int, default=100, help="Number of nodes to process per batch")
        parser.add_argument(
            "--outbox-max-attempts",
            type=int,
            default=self.outbox_max_attempts,
            help="Failed outbox retries before an entry is parked (0 parks on first failure)",
        )
        parser.add_argument(
            "--trash-sweep-interval",
            type=int,
            default=self.trash_sweep_interval,
            help="Seconds between expired-trash sweeps (0 disables the sweep)",
        )

    def _parse_options(self, options: dict) -> None:
        """Read worker-specific command-line options."""
        super()._parse_options(options)
        self.batch_size = options["batch_size"]
        self.outbox_max_attempts = options["outbox_max_attempts"]
        self.trash_sweep_interval = options["trash_sweep_interval"]

    def _loop_maintenance(self) -> None:
        """Drain the outbox and sweep expired trash between claims."""
        # Also runs after a claimed job, so --once does not exit with undrained
        # outbox rows.
        self._process_outbox(self.batch_size)
        self._sweep_expired_trash()

    def _handle_job_failure(self, job: FsNodeDeletionJob, exc: Exception) -> None:
        """Route a job-processing exception to the right recovery policy."""
        if isinstance(exc, ProtectedError):
            # An archive manifest still references this node. Roll back the
            # whole batch and retry later; this is not a terminal failure.
            self._reschedule_protected_job(job, exc)
        elif isinstance(exc, (OSError, DatabaseError, TimeoutError)):
            # Handle expected operational errors (disk, DB, timeouts)
            # Mark the job as failed and continue to the next one
            self._fail_job(job, exc)
        else:
            # Handle unexpected logic errors (bugs)
            self.stdout.write(self.style.ERROR(f"Unexpected error occurred: {exc}"))
            self._fail_job(job, exc)

    def _sweep_expired_trash(self) -> int:
        """Enqueue purge jobs for expired trash entries (throttled).

        Also reaps retained scaffolding that no longer protects anything.
        ``0`` interval disables the sweep.
        """
        if self.trash_sweep_interval <= 0:
            return 0
        current = time.monotonic()
        if current - self._last_trash_sweep < self.trash_sweep_interval:
            return 0
        self._last_trash_sweep = current
        try:
            created = enqueue_expired_trash_purges()
            reaped = reap_trash_scaffolding()
        except (OSError, DatabaseError, TimeoutError) as exc:
            self.stdout.write(self.style.WARNING(f"Trash sweep failed: {exc}"))
            return 0
        if created or reaped:
            self.stdout.write(
                f"Trash sweep: purged {created} entr{'y' if created == 1 else 'ies'}, "
                f"reaped {reaped} scaffold node{'s' if reaped != 1 else ''}"
            )
        return created

    def _process_job(self, job: FsNodeDeletionJob, batch_size: int | None = None) -> None:
        """Execute the deletion logic for a specific job in batches."""
        if batch_size is None:
            batch_size = self.batch_size

        if job.attempts > self.max_attempts:
            self._fail_job(job, Exception("Max attempts exceeded"))
            return

        # Update totals if not set
        if job.total_nodes == 0:
            job.total_nodes = FsNode.objects.filter(deletion_job=job).count()
            job.save(update_fields=("total_nodes",))

        # Process in batches: delete files first, then empty directories (leaf-first)
        while True:
            # Renew the lease on every batch so a slow batch is never mistaken
            # for an abandoned job and stolen by another worker mid-processing.
            job.locked_until = now() + timedelta(seconds=self.lock_timeout)
            job.save(update_fields=("locked_until",))

            # 1) Delete file nodes (definitely leaves)
            file_nodes = list(
                FsNode.objects.filter(deletion_job=job, type=FsNode.TypeChoices.FILE)
                .order_by("pk")[:batch_size]
            )
            if file_nodes:
                self._delete_file_nodes(file_nodes)
                # processed_nodes tracks attempted deletions in this pass, not
                # successful ones. Failed files stay in the job and are retried.
                job.processed_nodes += len(file_nodes)
                job.save(update_fields=("processed_nodes",))

            # 2) Delete empty directories (no children in objects - also leaves)
            if not (processed := bool(file_nodes)):
                dir_pks = list(
                    FsNode.objects.filter(
                        deletion_job=job,
                        type=FsNode.TypeChoices.DIRECTORY,
                    )
                    .annotate(
                        has_children=models.Exists(
                            FsNode.objects.filter(parent_id=models.OuterRef("pk"))
                        )
                    )
                    .filter(has_children=False)
                    .order_by("pk")
                    .values_list("pk", flat=True)[:batch_size]
                )
                if dir_pks:
                    deleted_count, _ = FsNode.objects.filter(pk__in=dir_pks).delete()
                    # Directories carry no bytes; release one slot per row that
                    # was actually deleted (a stolen batch must not release the
                    # rows another worker already freed). The job owner is the
                    # subtree owner for every node in it.
                    quota_services.release_nodes(job.owner_id, deleted_count)
                    job.processed_nodes += deleted_count
                    job.save(update_fields=("processed_nodes",))
                    processed = True

            if not processed:
                break

        remaining = FsNode.objects.filter(deletion_job=job).count()
        if remaining == 0:
            job.status = FsNodeDeletionJob.Status.DONE
            job.finished_at = now()
            job.locked_until = None
            job.save(update_fields=("status", "finished_at", "locked_until",))
            self.stdout.write(self.style.SUCCESS(f"Job {job.pk} completed"))
        else:
            # Extend lock and continue later
            job.locked_until = now() + timedelta(seconds=self.lock_timeout)
            job.save(update_fields=("locked_until",))

    @staticmethod
    def _delete_file_nodes(file_nodes: list[FsNode]) -> None:
        """
        Delete file rows and enqueue their physical objects in one transaction.

        The outbox row is the durable retry key. It is committed only if the
        whole `FsNode` batch is deleted, so `PROTECT` from an archive manifest
        rolls back both the rows and the outbox.
        """
        node_ids = [node.pk for node in file_nodes]
        # Quota is released from the rows this transaction actually sees under
        # lock, never from the pre-fetched batch: if a stolen job deleted the
        # same rows elsewhere, releasing by the stale list would double-count.
        # select_for_update() is a no-op on SQLite (where writers serialize),
        # so that backend keeps the old, smaller race window.
        sizes_by_owner: defaultdict[int, list[int]] = defaultdict(list)
        with transaction.atomic():
            qs = FsNode.objects.filter(pk__in=node_ids).select_for_update().values_list("pk", "owner_id", "size")
            for pk, owner_id, size in qs:
                sizes_by_owner[owner_id].append(size or 0)

            outbox = []
            for node in file_nodes:
                ref = node.storage_object
                if ref is None:
                    continue
                outbox.append(
                    PendingObjectDeletion(
                        storage_key=ref.storage_key,
                        object_key=ref.key,
                        node_uuid=node.pk,
                    )
                )
            if outbox:
                PendingObjectDeletion.objects.bulk_create(outbox, ignore_conflicts=True)

            # Use queryset delete to avoid FsNode.delete(), which would try to
            # remove the storage object a second time.
            FsNode.objects.filter(pk__in=node_ids).delete()

        for owner_id, sizes in sizes_by_owner.items():
            quota_services.release_usage(
                owner_id,
                bytes_delta=sum(sizes),
                nodes_delta=len(sizes),
            )

    def _process_outbox(self, batch_size: int) -> None:
        """Delete physical objects whose DB rows have already been removed."""
        # Entries at the retry cap are parked for manual triage; skipping them
        # here also keeps newer, healthy entries from starving behind a dead one.
        rows = list(
            PendingObjectDeletion.objects.filter(attempts__lt=self.outbox_max_attempts)
            .order_by("created_at", "pk")[:batch_size]
        )
        if not rows:
            return

        by_storage: dict[str, list[PendingObjectDeletion]] = {}
        for row in rows:
            by_storage.setdefault(row.storage_key, []).append(row)

        successful_ids: list[int] = []
        for storage_key, entries in by_storage.items():
            try:
                storage = fs_storages[storage_key]
            except Exception as exc:  # noqa: BLE001 - backend initialization can raise arbitrary errors
                self._mark_outbox_failure(entries, exc)
                continue

            names = [entry.storage_object.key for entry in entries]
            try:
                results = storage.delete_many(names)
            except Exception as exc:  # noqa: BLE001 - collect backend errors and retry
                self._mark_outbox_failure(entries, exc)
                continue

            for entry in entries:
                result = results.get(entry.storage_object.key)
                if result is True:
                    successful_ids.append(entry.pk)
                else:
                    self._mark_outbox_failure(
                        [entry],
                        result if isinstance(result, Exception) else OSError(
                            f"Storage did not delete "
                            f"{entry.storage_object.key!r}: {result!r}"
                        ),
                    )

        if successful_ids:
            PendingObjectDeletion.objects.filter(pk__in=successful_ids).delete()

    def _mark_outbox_failure(
        self,
        entries: list[PendingObjectDeletion],
        exc: Exception,
    ) -> None:
        message = str(exc)[:4000]
        for entry in entries:
            entry.attempts += 1
            entry.last_error = message
            entry.save(update_fields=("attempts", "last_error"))
            if entry.attempts >= self.outbox_max_attempts:
                # Parked here on purpose: the row stays (with last_error) for
                # manual triage instead of being retried forever.
                self.stdout.write(
                    self.style.WARNING(
                        f"Outbox entry parked after {entry.attempts} failed attempts "
                        f"({entry.storage_key}:{entry.object_key}): {message}"
                    )
                )

    def _reschedule_protected_job(self, job: FsNodeDeletionJob, exc: ProtectedError) -> None:
        """Retry a job later when an archive manifest still protects its nodes."""
        job.status = FsNodeDeletionJob.Status.PENDING
        # The claim already incremented attempts; protection is not a failed try.
        job.attempts = max(0, job.attempts - 1)
        job.scheduled_at = now() + self.PROTECTED_RETRY_DELAY
        job.locked_until = None
        job.locked_by = ""
        job.last_error = str(exc)[:4000]
        job.save(
            update_fields=(
                "status",
                "attempts",
                "scheduled_at",
                "locked_until",
                "locked_by",
                "last_error",
            )
        )
        self.stdout.write(
            self.style.WARNING(
                f"Job {job.pk} is protected by an archive manifest; retry scheduled"
            )
        )

    def _fail_job(self, job: FsNodeDeletionJob, exc: Exception) -> None:
        """Handle job failure. Database errors are retried, other errors are terminal."""
        job.last_error = str(exc)[:4000]
        job.locked_until = None
        job.locked_by = ""

        if isinstance(exc, DatabaseError) and job.attempts < self.max_attempts:
            job.status = FsNodeDeletionJob.Status.PENDING
            job.save(update_fields=("status", "last_error", "locked_until", "locked_by"))
            self.stdout.write(self.style.WARNING(f"Job {job.pk} will be retried due to database error: {exc}"))
            return

        job.status = (
            FsNodeDeletionJob.Status.TIMEOUT if isinstance(exc, DatabaseError)
            else FsNodeDeletionJob.Status.FAILED
        )
        job.finished_at = now()
        job.save(update_fields=("status", "finished_at", "last_error", "locked_until", "locked_by"))
        self.stdout.write(self.style.ERROR(f"Job {job.pk} failed: {exc}"))


Command = DeletionWorker
