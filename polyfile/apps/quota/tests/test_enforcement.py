"""Integration tests for quota enforcement across storage, share and trash flows."""

import io
import json
import tempfile
import uuid
from datetime import timedelta
from unittest.mock import patch

from django.core.management import call_command
from django.http import HttpResponse
from django.test import RequestFactory, TestCase, override_settings
from django.urls import reverse
from django.utils.timezone import now as tz_now

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.accounts.models import User
from polyfile.apps.quota import services
from polyfile.apps.quota.factories import QuotaPolicyFactory
from polyfile.apps.quota.models import QuotaUsage
from polyfile.apps.share.services import create_public_share, revoke_public_share
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
    use_storage,
)
from polyfile.apps.storage.models import FsNode, FsNodeDeletionJob, TempUpload
from polyfile.apps.storage.trash_service import (
    empty_trash,
    purge_trash_entry,
    reap_trash_scaffolding,
    restore_fs_node,
    trash_fs_node,
)
from polyfile.apps.storage.upload_service import save_upload
from polyfile.apps.storage.utils import remove_fs_node
from polyfile.core import exceptions

QUOTA_ON = override_settings(POLYFILE_QUOTA_ENABLED=True)


def _usage(user: User) -> QuotaUsage:
    usage = QuotaUsage.objects.filter(user=user).first()
    if usage is None:
        return QuotaUsage(user=user, used_bytes=0, used_nodes=0)
    return usage


class EnforcementTestCase(TestCase):
    """Base setup: user with a real on-disk backend and quota enabled."""

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.storage = self.enterContext(
            use_storage(self.temp_dir, "%Y/%m/%d"),
        )
        self.user = UserFactory()
        self.client.force_login(self.user)

    def mkdir(self, name: str, parent_id: uuid.UUID | None = None) -> HttpResponse:
        return self.client.post(
            reverse("fs_node_mkdir"),
            data=json.dumps({"parent_id": parent_id, "name": name}),
            content_type="application/json",
        )

    def touch(self, name: str, parent_id: uuid.UUID | None = None, replace: bool = False) -> HttpResponse:
        return self.client.post(
            reverse("fs_node_touch"),
            data=json.dumps({
                "parent_id": parent_id,
                "name": name,
                "replace": replace,
            }),
            content_type="application/json",
        )

    def upload_body(self, node: FsNode, body: bytes) -> None:
        request = RequestFactory().post(
            "/",
            data=body,
            content_type="application/octet-stream",
        )
        save_upload(node, request)

    def run_worker(self) -> None:
        call_command(
            "run_deletion_worker", "--once",
            stdout=io.StringIO(), stderr=io.StringIO(),
        )


@QUOTA_ON
class NodeEnforcementTests(EnforcementTestCase):
    """``max_nodes`` at the mkdir/touch entry points."""

    def setUp(self) -> None:
        super().setUp()
        QuotaPolicyFactory(name="p", is_default=True, max_nodes=2)

    def test_mkdir_consumes_node_slots(self) -> None:
        self.assertEqual(self.mkdir("a").status_code, 200)
        self.assertEqual(self.mkdir("b").status_code, 200)
        self.assertEqual(_usage(self.user).used_nodes, 2)

    def test_mkdir_over_limit_is_rejected_with_details(self) -> None:
        self.mkdir("a")
        self.mkdir("b")

        response = self.mkdir("c")

        self.assertEqual(response.status_code, 507)
        data = response.json()
        self.assertEqual(data["error_id"], "QuotaExceeded")
        self.assertEqual(data["dimension"], "nodes")
        self.assertEqual(data["limit"], 2)
        self.assertEqual(data["used"], 2)
        self.assertEqual(data["requested"], 1)
        self.assertEqual(data["remaining"], 0)
        # The rejected create must not leak a slot.
        self.assertEqual(_usage(self.user).used_nodes, 2)

    def test_directories_and_files_share_the_node_budget(self) -> None:
        self.mkdir("dir")

        response = self.touch("file.txt")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(_usage(self.user).used_nodes, 2)

    def test_touch_over_limit_is_rejected(self) -> None:
        self.mkdir("a")
        self.touch("b.txt")

        response = self.touch("c.txt")

        self.assertEqual(response.status_code, 507)
        self.assertEqual(_usage(self.user).used_nodes, 2)

    def test_replace_does_not_consume_a_slot_and_works_over_limit(self) -> None:
        self.mkdir("a")
        first = self.touch("notes.txt")
        self.assertEqual(first.status_code, 200)

        # A same-name file replace reuses the node: no slot needed, so it
        # must stay allowed even with the node budget exhausted.
        response = self.touch("notes.txt", replace=True)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(_usage(self.user).used_nodes, 2)

    def test_replace_of_a_directory_conflicts_without_consuming_a_slot(self) -> None:
        self.mkdir("a")
        self.mkdir("b")  # budget exhausted

        # Replacing an existing directory is a conflict (409); it never grows
        # the tree, so no node slot may be consumed (or refunded) for it.
        response = self.touch("b", replace=True)

        self.assertEqual(response.status_code, 409)
        self.assertEqual(_usage(self.user).used_nodes, 2)


@QUOTA_ON
class UploadEnforcementTests(EnforcementTestCase):
    """``max_bytes`` and ``max_file_size`` in the upload pipeline."""

    def setUp(self) -> None:
        super().setUp()
        QuotaPolicyFactory(name="p", is_default=True, max_bytes=100)

    def _new_file_node(self, name: str = "data.bin") -> FsNode:
        response = self.touch(name)
        self.assertEqual(response.status_code, 200, response.content)
        return FsNode.active.get(name=name, owner=self.user)

    def test_upload_consumes_bytes(self) -> None:
        node = self._new_file_node()

        self.upload_body(node, b"x" * 60)

        node.refresh_from_db()
        self.assertEqual(node.size, 60)
        self.assertEqual(_usage(self.user).used_bytes, 60)

    def test_growth_over_max_bytes_is_rejected_and_node_keeps_old_content(self) -> None:
        node = self._new_file_node()
        self.upload_body(node, b"x" * 60)

        with self.assertRaises(exceptions.QuotaExceeded) as ctx:
            self.upload_body(node, b"y" * 110)

        self.assertEqual(ctx.exception.status_code, 507)
        self.assertEqual(ctx.exception.extra["dimension"], "bytes")
        self.assertEqual(ctx.exception.extra["limit"], 100)
        node.refresh_from_db()
        self.assertEqual(node.size, 60)
        self.assertEqual(_usage(self.user).used_bytes, 60)

    def test_two_uploads_cannot_overshoot_the_limit(self) -> None:
        """Sequential race for the remaining bytes: one wins, one is refused."""
        first = self._new_file_node("a.bin")
        second = self._new_file_node("b.bin")

        self.upload_body(first, b"x" * 98)
        with self.assertRaises(exceptions.QuotaExceeded):
            self.upload_body(second, b"x" * 5)

        self.assertEqual(_usage(self.user).used_bytes, 98)

    def test_replace_bigger_consumes_only_the_growth(self) -> None:
        node = self._new_file_node()
        self.upload_body(node, b"x" * 60)

        self.upload_body(node, b"x" * 80)

        self.assertEqual(_usage(self.user).used_bytes, 80)

    def test_replace_smaller_returns_the_freed_bytes(self) -> None:
        node = self._new_file_node()
        self.upload_body(node, b"x" * 80)

        self.upload_body(node, b"x" * 30)

        self.assertEqual(_usage(self.user).used_bytes, 30)

    def test_failed_metadata_persist_refunds_the_consumed_bytes(self) -> None:
        """A replacement whose metadata commit fails must not leave the
        charged bytes behind; the real used_bytes returns to its prior value."""
        node = self._new_file_node()
        self.upload_body(node, b"x" * 60)

        with (
            patch.object(
                node, "save", side_effect=OSError("database connection lost"),
            ),
            self.assertRaises(OSError),
        ):
            self.upload_body(node, b"x" * 80)

        self.assertEqual(_usage(self.user).used_bytes, 60)

    def test_over_limit_user_can_shrink_but_not_grow(self) -> None:
        """Read-only for growth: after a downgrade the user frees space by
        uploading a smaller file, but growing stays blocked."""
        node = self._new_file_node()
        self.upload_body(node, b"x" * 100)
        # Downgrade: the administrator tightens the policy below current use.
        services.invalidate_policy_cache(self.user)
        policy = services.get_effective_policy(self.user)
        policy.max_bytes = 40
        policy.save(update_fields=("max_bytes",))
        services.invalidate_policy_cache(self.user)

        # Growing past the current size stays blocked while over the limit.
        with self.assertRaises(exceptions.QuotaExceeded):
            self.upload_body(node, b"x" * 150)

        # Shrinking is always allowed, even when already over the limit.
        self.upload_body(node, b"x" * 25)
        self.assertEqual(_usage(self.user).used_bytes, 25)

    def test_per_file_limit_aborts_the_stream_midway(self) -> None:
        """Chunked upload without a trustworthy length: the counted bytes
        still hit the per-file limit mid-stream."""
        services.invalidate_policy_cache(self.user)
        policy = services.get_effective_policy(self.user)
        policy.max_file_size = 10
        policy.save(update_fields=("max_file_size",))
        services.invalidate_policy_cache(self.user)
        node = self._new_file_node()

        request = RequestFactory().post(
            "/",
            data=b"x" * 50,
            content_type="application/octet-stream",
        )
        # Simulate a chunked request: no usable Content-Length.
        request.META["CONTENT_LENGTH"] = ""

        with self.assertRaises(exceptions.FileTooLarge) as ctx:
            save_upload(node, request)

        self.assertEqual(ctx.exception.status_code, 413)
        node.refresh_from_db()
        self.assertEqual(node.size, 0)
        self.assertEqual(_usage(self.user).used_bytes, 0)


@QUOTA_ON
class UploadViewEnforcementTests(EnforcementTestCase):
    """Token upload endpoint: owner quota, early reject, session cleanup."""

    def setUp(self) -> None:
        super().setUp()
        QuotaPolicyFactory(
            name="p", is_default=True, max_bytes=100, max_file_size=50,
        )

    def _open_session(self, name: str = "via-token.bin") -> TempUpload:
        response = self.touch(name)
        self.assertEqual(response.status_code, 200, response.content)
        return TempUpload.objects.get(fs_node__name=name, fs_node__owner=self.user)

    def test_declared_content_length_larger_than_limit_is_rejected_early(self) -> None:
        session = self._open_session()

        response = self.client.post(
            reverse("upload_file", kwargs={"token": session.token}),
            data=b"x" * 60,
            content_type="application/octet-stream",
        )

        self.assertEqual(response.status_code, 413)
        data = response.json()
        self.assertEqual(data["error_id"], "FileTooLarge")
        self.assertEqual(data["dimension"], "file_size")
        self.assertEqual(data["limit"], 50)
        # The rejected session is ended: it stops counting as concurrent.
        session.refresh_from_db()
        self.assertEqual(session.status, TempUpload.Status.FAILED)
        self.assertEqual(_usage(self.user).used_bytes, 0)

    def test_anonymous_upload_enforces_the_node_owners_quota(self) -> None:
        """The token endpoint needs no login; the quota belongs to the node
        owner, never to the anonymous uploader."""
        session = self._open_session()
        # Lift the per-file cap so the storage-bytes quota is what fires.
        policy = services.get_effective_policy(self.user)
        policy.max_file_size = None
        policy.save(update_fields=("max_file_size",))
        services.invalidate_policy_cache(self.user)
        self.client.logout()

        response = self.client.post(
            reverse("upload_file", kwargs={"token": session.token}),
            data=b"x" * 120,
            content_type="application/octet-stream",
        )

        self.assertEqual(response.status_code, 507)
        data = response.json()
        self.assertEqual(data["error_id"], "QuotaExceeded")
        self.assertEqual(data["dimension"], "bytes")
        session.refresh_from_db()
        self.assertEqual(session.status, TempUpload.Status.FAILED)

    def test_quota_rejection_does_not_mark_a_successful_session_failed(self) -> None:
        session = self._open_session()

        response = self.client.post(
            reverse("upload_file", kwargs={"token": session.token}),
            data=b"x" * 10,
            content_type="application/octet-stream",
        )

        self.assertEqual(response.status_code, 200, response.content)
        session.refresh_from_db()
        self.assertEqual(session.status, TempUpload.Status.COMPLETE)
        self.assertEqual(_usage(self.user).used_bytes, 10)


@QUOTA_ON
class ConcurrentUploadTests(EnforcementTestCase):
    """``max_concurrent_uploads`` at the touch entry point."""

    def setUp(self) -> None:
        super().setUp()
        QuotaPolicyFactory(name="p", is_default=True, max_concurrent_uploads=1)

    def test_touch_over_the_session_limit_is_rejected(self) -> None:
        first = self.touch("a.txt")
        self.assertEqual(first.status_code, 200, first.content)

        second = self.touch("b.txt")

        self.assertEqual(second.status_code, 429)
        data = second.json()
        self.assertEqual(data["error_id"], "TooManyConcurrentUploads")
        self.assertEqual(data["dimension"], "concurrent_uploads")
        self.assertEqual(data["limit"], 1)
        self.assertEqual(data["used"], 1)

    def test_retouching_the_same_node_does_not_count_against_the_limit(self) -> None:
        self.assertEqual(self.touch("a.txt").status_code, 200)

        response = self.touch("a.txt", replace=True)

        self.assertEqual(response.status_code, 200, response.content)

    def test_stale_sessions_past_the_ttl_do_not_count(self) -> None:
        self.touch("a.txt")
        stale = TempUpload.objects.get()
        stale_cutoff = tz_now() - (
            services.upload_session_ttl() + timedelta(minutes=1)
        )
        TempUpload.objects.filter(pk=stale.pk).update(created_at=stale_cutoff)

        response = self.touch("b.txt")

        self.assertEqual(response.status_code, 200, response.content)


@QUOTA_ON
class ShareEnforcementTests(EnforcementTestCase):
    """``max_active_shares`` in share creation and reactivation."""

    def setUp(self) -> None:
        super().setUp()
        QuotaPolicyFactory(name="p", is_default=True, max_active_shares=1)
        self.root = FsNodeDirectoryFactory(
            name="root", owner=self.user,
        )
        self.other = FsNodeDirectoryFactory(
            name="other", owner=self.user,
        )

    def test_share_creation_counts_against_the_limit(self) -> None:
        create_public_share(self.user, self.root)

        with self.assertRaises(exceptions.QuotaExceeded) as ctx:
            create_public_share(self.user, self.other)

        self.assertEqual(ctx.exception.status_code, 507)
        self.assertEqual(ctx.exception.extra["dimension"], "active_shares")

    def test_share_api_over_limit_returns_507(self) -> None:
        create_public_share(self.user, self.root)

        response = self.client.post(
            reverse("share-list"),
            data=json.dumps({"node_id": str(self.other.pk)}),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 507)

    def test_revoke_frees_the_slot(self) -> None:
        share = create_public_share(self.user, self.root)
        revoke_public_share(self.user, share.token)

        # After the revoke the slot is free again.
        create_public_share(self.user, self.other)  # must not raise

    def test_reactivation_over_the_limit_is_rejected(self) -> None:
        share = create_public_share(self.user, self.root)
        revoke_public_share(self.user, share.token)
        create_public_share(self.user, self.other)  # takes the single slot

        with self.assertRaises(exceptions.QuotaExceeded):
            create_public_share(self.user, self.root)  # reactivation: blocked

    def test_refreshing_an_active_share_is_never_blocked(self) -> None:
        create_public_share(self.user, self.root)

        # Re-sharing an already active node stays idempotent and is not
        # blocked, even with the budget exhausted by this very share.
        share = create_public_share(self.user, self.root)

        self.assertIsNone(share.revoked_at)


@QUOTA_ON
class TrashLifecycleTests(EnforcementTestCase):
    """Trash keeps counting until the worker purges; restore never double-counts."""

    def setUp(self) -> None:
        super().setUp()
        QuotaPolicyFactory(name="p", is_default=True)
        self.root = FsNodeDirectoryFactory(
            name="root", owner=self.user,
        )
        self.sub = FsNodeDirectoryFactory(
            name="sub", owner=self.user, parent=self.root,
        )
        self.file = FsNodeFileFactory(
            name="f.txt", owner=self.user,
            parent=self.sub, size=50,
        )
        # Establish the steady-state counters as the running system would.
        services.recalculate_usage(self.user)

    def test_trash_and_restore_do_not_change_the_counters(self) -> None:
        usage_before = _usage(self.user)
        bytes_before, nodes_before = usage_before.used_bytes, usage_before.used_nodes

        trashed = trash_fs_node(self.user, self.file.pk)
        self.assertEqual(
            (_usage(self.user).used_bytes, _usage(self.user).used_nodes),
            (bytes_before, nodes_before),
        )

        restore_fs_node(self.user, trashed.pk)
        self.assertEqual(
            (_usage(self.user).used_bytes, _usage(self.user).used_nodes),
            (bytes_before, nodes_before),
        )

    def test_purge_releases_bytes_and_nodes_via_the_worker(self) -> None:
        trashed = trash_fs_node(self.user, self.root.pk)
        purge_trash_entry(self.user, trashed.pk)
        # The decrement happens only in the worker: right after the purge the
        # counters still hold the pre-purge values.
        self.assertEqual(_usage(self.user).used_nodes, 3)
        self.run_worker()
        self.run_worker()

        self.assertEqual(_usage(self.user).used_nodes, 0)
        self.assertEqual(_usage(self.user).used_bytes, 0)

    def test_empty_trash_releases_everything_via_the_worker(self) -> None:
        trash_fs_node(self.user, self.file.pk)
        trash_fs_node(self.user, self.root.pk)
        empty_trash(self.user)

        self.run_worker()  # claims the root batch: the subtree still holds the
        # separately-trashed file, so the directories cannot be deleted yet
        self.run_worker()  # claims the file batch: the file row is deleted

        # The root batch sat out its worker lock while the file blocked the
        # subtree; once the lock lapses (as time would do), the worker
        # re-claims the job and removes the remaining scaffolding.
        FsNodeDeletionJob.objects.update(locked_until=tz_now() - timedelta(seconds=1))
        self.run_worker()

        self.assertEqual(_usage(self.user).used_nodes, 0)
        self.assertEqual(_usage(self.user).used_bytes, 0)

    def test_retained_scaffolding_counts_until_reaped(self) -> None:
        # Trash the file, then permanently delete its parent chain: the
        # directories survive as retained scaffolding and still count.
        trash_fs_node(self.user, self.file.pk)
        remove_fs_node(self.user, self.root.pk)
        self.assertEqual(_usage(self.user).used_nodes, 3)

        purge_trash_entry(self.user, self.file.pk)
        self.run_worker()
        self.run_worker()
        self.assertEqual(_usage(self.user).used_nodes, 2)

        reaped = reap_trash_scaffolding()
        self.assertEqual(reaped, 2)
        self.assertEqual(_usage(self.user).used_nodes, 0)

    def test_restore_merge_returns_the_scaffolding_slot(self) -> None:
        trash_fs_node(self.user, self.file.pk)
        remove_fs_node(self.user, self.root.pk)
        # A new active tree with the same names appears.
        new_root = FsNodeDirectoryFactory(
            name="root", owner=self.user,
        )
        new_sub = FsNodeDirectoryFactory(
            name="sub", owner=self.user, parent=new_root,
        )
        services.recalculate_usage(self.user)
        self.assertEqual(_usage(self.user).used_nodes, 5)

        restore_fs_node(self.user, self.file.pk)

        # The retained scaffolding rows were merged away: 3 rows remain.
        self.assertEqual(_usage(self.user).used_nodes, 3)
        restored = FsNode.active.get(pk=self.file.pk)
        self.assertEqual(restored.parent_id, new_sub.pk)


@QUOTA_ON
class OverLimitReadOnlyTests(EnforcementTestCase):
    """An over-limit user stays read-only for growth but may delete."""

    def setUp(self) -> None:
        super().setUp()
        self.policy = QuotaPolicyFactory(name="p", is_default=True, max_nodes=1)

    def test_over_limit_user_cannot_create_but_can_delete(self) -> None:
        self.assertEqual(self.mkdir("full").status_code, 200)
        response = self.mkdir("one-more")
        self.assertEqual(response.status_code, 507)

        # Deleting (and clearing the trash) is always allowed.
        node = FsNode.active.get(name="full", owner=self.user)
        delete = self.client.delete(
            reverse("fs_node_by_id", kwargs={"node_id": node.pk}),
        )
        self.assertEqual(delete.status_code, 200)

    def test_superuser_does_not_bypass_the_quota(self) -> None:
        staff = UserFactory(storage_key=self.storage, is_superuser=True)
        self.client.force_login(staff)

        self.assertEqual(self.mkdir("a").status_code, 200)
        response = self.mkdir("b")

        self.assertEqual(response.status_code, 507)


QUOTA_OFF = override_settings(POLYFILE_QUOTA_ENABLED=False)


@QUOTA_OFF
class DisabledQuotaTests(EnforcementTestCase):
    """With the feature flag off nothing is enforced and no rows are written."""

    def test_mkdir_is_unlimited_without_the_flag(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_nodes=1)

        for index in range(3):
            response = self.mkdir(f"dir-{index}")
            self.assertEqual(response.status_code, 200, response.content)

        self.assertFalse(QuotaUsage.objects.filter(user=self.user).exists())

    def test_upload_is_unlimited_without_the_flag(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_bytes=1)
        self.assertEqual(self.touch("big.bin").status_code, 200)
        node = FsNode.active.get(name="big.bin", owner=self.user)
        self.upload_body(node, b"x" * 5000)

        self.assertEqual(_usage(self.user).used_bytes, 0)
