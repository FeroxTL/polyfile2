"""Tests for ``purge_stale_uploads``: stale sessions and abandoned touch nodes."""

import io
from datetime import timedelta

from django.core.management import call_command
from django.db import models
from django.test import TestCase, override_settings
from django.utils.timezone import now as tz_now

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.quota.factories import QuotaUsageFactory
from polyfile.apps.quota.models import QuotaUsage
from polyfile.apps.share.services import create_public_share
from polyfile.apps.storage.factories import FsNodeFileFactory
from polyfile.apps.storage.models import FsNode, TempUpload

QUOTA_ON = override_settings(POLYFILE_QUOTA_ENABLED=True)

# Older than the default TTL (1h), so every run sees it as stale.
STALE_AGE = timedelta(hours=2)


def _age(instance: models.Model) -> None:
    """Backdate ``created_at`` so the command treats the row as stale."""
    instance.__class__.objects.filter(pk=instance.pk).update(
        created_at=tz_now() - STALE_AGE,
    )


class PurgeStaleUploadTests(TestCase):

    def setUp(self) -> None:
        self.user = UserFactory()

    def _purge(self, **options) -> str:
        stdout = io.StringIO()
        call_command("purge_stale_uploads", stdout=stdout, stderr=io.StringIO(), **options)
        return stdout.getvalue()

    def _placeholder_file(self) -> FsNode:
        """A file node created by touch whose upload never started."""
        return FsNodeFileFactory(owner=self.user, size=0, object_key="")

    def test_stale_uploading_session_is_canceled(self) -> None:
        stale = TempUpload.objects.create(fs_node=self._placeholder_file())
        _age(stale)
        fresh = TempUpload.objects.create(fs_node=self._placeholder_file())

        self._purge()

        stale.refresh_from_db()
        fresh.refresh_from_db()
        self.assertEqual(stale.status, TempUpload.Status.CANCELED)
        self.assertEqual(fresh.status, TempUpload.Status.UPLOADING)

    def test_completed_sessions_past_ttl_are_deleted(self) -> None:
        old_complete = TempUpload.objects.create(fs_node=self._placeholder_file())
        _age(old_complete)
        old_complete.mark_complete()
        fresh_complete = TempUpload.objects.create(fs_node=self._placeholder_file())
        fresh_complete.mark_complete()

        self._purge()

        self.assertFalse(TempUpload.objects.filter(pk=old_complete.pk).exists())
        self.assertTrue(TempUpload.objects.filter(pk=fresh_complete.pk).exists())

    @QUOTA_ON
    def test_placeholder_node_is_purged_and_slot_released(self) -> None:
        placeholder = self._placeholder_file()
        _age(placeholder)
        FsNodeFileFactory(owner=self.user, object_key="uploads/notes.txt", size=42)
        QuotaUsageFactory(user=self.user, used_nodes=1)

        self._purge()

        self.assertFalse(FsNode.active.filter(pk=placeholder.pk).exists())
        self.assertEqual(QuotaUsage.objects.get(user=self.user).used_nodes, 0)

    @QUOTA_ON
    def test_purge_without_placeholders_leaves_quota_untouched(self) -> None:
        """No stale placeholders means no slot is released."""
        QuotaUsageFactory(user=self.user, used_nodes=3)

        self._purge()

        self.assertEqual(QuotaUsage.objects.get(user=self.user).used_nodes, 3)

    def test_shared_placeholder_is_not_purged(self) -> None:
        node = self._placeholder_file()
        _age(node)
        create_public_share(self.user, node)
        QuotaUsageFactory(user=self.user, used_nodes=1)

        self._purge()

        self.assertTrue(FsNode.active.filter(pk=node.pk).exists())
        self.assertEqual(QuotaUsage.objects.get(user=self.user).used_nodes, 1)

    def test_dry_run_changes_nothing(self) -> None:
        session = TempUpload.objects.create(fs_node=self._placeholder_file())
        _age(session)
        placeholder = self._placeholder_file()
        _age(placeholder)
        QuotaUsageFactory(user=self.user, used_nodes=1)

        output = self._purge(dry_run=True)

        self.assertTrue(output.startswith("Would clean up"))
        session.refresh_from_db()
        self.assertEqual(session.status, TempUpload.Status.UPLOADING)
        self.assertTrue(FsNode.active.filter(pk=placeholder.pk).exists())
        self.assertEqual(QuotaUsage.objects.get(user=self.user).used_nodes, 1)

    def test_ttl_override_respects_argument(self) -> None:
        placeholder = self._placeholder_file()
        _age(placeholder)
        QuotaUsageFactory(user=self.user, used_nodes=1)

        self._purge(ttl="3h")
        self.assertTrue(FsNode.active.filter(pk=placeholder.pk).exists())

        self._purge()
        self.assertFalse(FsNode.active.filter(pk=placeholder.pk).exists())