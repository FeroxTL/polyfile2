import uuid
from collections.abc import Callable
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import patch

from axes.models import AccessFailureLog
from django.core.checks import ERROR
from django.test import SimpleTestCase, TestCase, override_settings
from django.urls import reverse
from django.utils import timezone

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.accounts.models import ApiKey
from polyfile.apps.monitoring.views import (
    BAD,
    OK,
    WARN,
    _backlog_level,
    _failed_jobs_level,
    _hint,
    _human_size,
    _pending_wipe_level,
    _trash_level,
)
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
    PendingObjectDeletionFactory,
)
from polyfile.apps.storage.models import (
    FsNode,
    FsNodeDeletionJob,
    TempUpload,
)


class BadgeLogicTests(SimpleTestCase):
    def test_failed_jobs_levels(self) -> None:
        self.assertEqual(_failed_jobs_level(0), OK)
        self.assertEqual(_failed_jobs_level(1), WARN)
        self.assertEqual(_failed_jobs_level(4), WARN)
        self.assertEqual(_failed_jobs_level(5), BAD)

    def test_backlog_levels(self) -> None:
        self.assertEqual(_backlog_level(10, False), OK)
        self.assertEqual(_backlog_level(11, False), WARN)
        self.assertEqual(_backlog_level(25, False), WARN)
        self.assertEqual(_backlog_level(26, False), BAD)
        self.assertEqual(_backlog_level(0, True), BAD)

    def test_trash_levels(self) -> None:
        self.assertEqual(_trash_level(0, 0), OK)
        self.assertEqual(_trash_level(0, 1), WARN)
        self.assertEqual(_trash_level(1, 0), WARN)
        self.assertEqual(_trash_level(4, 0), WARN)
        self.assertEqual(_trash_level(5, 0), BAD)

    def test_pending_wipe_levels(self) -> None:
        self.assertEqual(_pending_wipe_level(0, False), OK)
        self.assertEqual(_pending_wipe_level(1024, False), WARN)
        self.assertEqual(_pending_wipe_level(0, True), OK)
        self.assertEqual(_pending_wipe_level(1024, True), BAD)

    def test_human_size_uses_binary_units(self) -> None:
        self.assertEqual(_human_size(0), "0 B")
        self.assertEqual(_human_size(512), "512 B")
        self.assertEqual(_human_size(1024), "1 KB")
        self.assertEqual(_human_size(1024 * 1024), "1 MB")
        self.assertEqual(_human_size(1024 * 1024 + 512 * 1024), "1.5 MB")
        self.assertEqual(_human_size(5 * 1024 ** 3), "5 GB")

    def test_human_size_caps_at_tb(self) -> None:
        self.assertTrue(_human_size(1024 ** 4).endswith("TB"))

    def test_hint_collapses_whitespace_and_truncates(self) -> None:
        self.assertEqual(_hint("a\n\nb"), "a b")
        long = _hint("x" * 300)
        self.assertTrue(long.endswith("…"))
        self.assertLessEqual(len(long), 161)


class ServerStatusAccessTests(TestCase):
    def setUp(self) -> None:
        self.regular = UserFactory()
        self.staff = UserFactory(username="staff", is_staff=True, is_superuser=True)

    def test_anonymous_redirects_to_admin_login(self) -> None:
        response = self.client.get("/admin/status/")
        self.assertEqual(response.status_code, 302)
        self.assertIn("/admin/login/", response.headers["Location"])

    def test_non_staff_redirects_to_admin_login(self) -> None:
        self.client.force_login(self.regular)
        response = self.client.get("/admin/status/")
        # user_passes_test behind staff_member_required redirects, not 403.
        self.assertEqual(response.status_code, 302)
        self.assertIn("/admin/login/", response.headers["Location"])

    def test_staff_sees_page_inside_admin_chrome(self) -> None:
        self.client.force_login(self.staff)
        response = self.client.get("/admin/status/")
        self.assertEqual(response.status_code, 200)
        html = response.content.decode()
        self.assertIn("Server status", html)
        # Wrapped in the standard admin chrome (header with logo and site menu).
        self.assertIn('id="header"', html)


class AdminSiteEntryTests(TestCase):
    def test_entry_on_admin_index(self) -> None:
        self.client.force_login(UserFactory(username="staff", is_staff=True, is_superuser=True))
        html = self.client.get("/admin/").content.decode()
        self.assertIn("Server status", html)
        self.assertIn('href="/admin/status/"', html)

    def test_entry_in_nav_sidebar_of_other_admin_pages(self) -> None:
        self.client.force_login(UserFactory(username="staff", is_staff=True, is_superuser=True))
        html = self.client.get(reverse("admin:accounts_user_changelist")).content.decode()
        self.assertIn('href="/admin/status/"', html)


class ServerStatusContentTests(TestCase):
    def setUp(self) -> None:
        now = timezone.now()
        self.client.force_login(UserFactory(username="staff", is_staff=True, is_superuser=True))
        owner = UserFactory()

        FsNodeDeletionJob.objects.create(
            owner=owner,
            root_node_uuid=uuid.uuid4(),
            root_node_name="secret-folder",
            status=FsNodeDeletionJob.Status.FAILED,
            last_error="disk full " * 20,
        )
        PendingObjectDeletionFactory(attempts=5)

        file_node = FsNodeFileFactory(owner=owner)
        upload = TempUpload.objects.create(fs_node=file_node)
        TempUpload.objects.filter(pk=upload.pk).update(created_at=now - timedelta(minutes=45))

        trash_node = FsNodeDirectoryFactory(owner=owner)
        FsNode.objects.filter(pk=trash_node.pk).update(
            trashed_at=now - timedelta(days=10),
            trash_purge_after=now - timedelta(hours=2),
        )
        ApiKey.objects.create(
            user=owner,
            name="cli",
            prefix=uuid.uuid4().hex[:16],
            key_hash="0" * 64,
            expires_at=now + timedelta(days=3),
        )
        AccessFailureLog.objects.create(
            username="attacker",
            ip_address="203.0.113.7",
            user_agent="curl",
            http_accept="*/*",
            path_info="/admin/login/",
            locked_out=True,
        )

    def page(self) -> str:
        return self.client.get("/admin/status/").content.decode()

    def test_failed_job_hint_names_root_node(self) -> None:
        self.assertIn("secret-folder", self.page())

    def test_backend_type_shown_without_options(self) -> None:
        html = self.page()
        self.assertIn("FileSystemBackend", html)
        self.assertNotIn("POLYFILE_DATA_DIR", html)

    def test_stuck_objects_and_uploads_flagged(self) -> None:
        html = self.page()
        self.assertIn("failed 5+ times", html)
        self.assertIn("running too long", html)

    def test_axes_locked_out_hint(self) -> None:
        self.assertIn("locked out", self.page())

    @patch("polyfile.apps.monitoring.views.run_checks")
    def test_check_items_rendered(
        self, mock_run_checks: Callable[..., list[SimpleNamespace]],
    ) -> None:
        mock_run_checks.return_value = [
            SimpleNamespace(level=ERROR, msg="misconfigured secret key", id="polyfile.core.E001"),
        ]
        html = self.page()
        self.assertIn("polyfile.core.E001", html)
        self.assertIn("misconfigured secret key", html)


class ServerStatusPendingWipeTests(TestCase):
    def setUp(self) -> None:
        self.client.force_login(UserFactory(username="staff", is_staff=True, is_superuser=True))

    def page(self) -> str:
        return self.client.get("/admin/status/").content.decode()

    def test_empty_state_shows_zero_without_breakdown(self) -> None:
        html = self.page()
        self.assertIn("Pending physical deletion", html)
        self.assertIn("0 B", html)

    def test_lists_top_users_by_pending_bytes(self) -> None:
        alice = UserFactory(username="alice")
        bob = UserFactory(username="bob")
        now = timezone.now()
        FsNode.objects.filter(
            pk__in=[
                FsNodeFileFactory(owner=alice, size=3 * 1024 ** 3).pk,
                FsNodeFileFactory(owner=alice, size=512 * 1024 ** 2).pk,
                FsNodeFileFactory(owner=bob, size=256 * 1024 ** 2).pk,
            ],
        ).update(deleted_at=now)

        html = self.page()
        self.assertIn("alice 3.5 GB", html)
        self.assertIn("bob 256 MB", html)
        # The largest owner is listed first.
        self.assertLess(html.index("alice 3.5 GB"), html.index("bob 256 MB"))


class StorageBackendSecretTests(TestCase):
    @override_settings(
        STORAGE_BACKENDS={
            "s3": {
                "BACKEND": "polyfile.contrib.backends.s3.S3Backend",
                "OPTIONS": {"secret_access_key": "TOPSECRET123"},
            },
        },
    )
    def test_only_backend_type_shown(self) -> None:
        self.client.force_login(UserFactory(username="staff", is_staff=True, is_superuser=True))
        response = self.client.get("/admin/status/")
        html = response.content.decode()
        self.assertContains(response, "S3Backend")
        self.assertNotIn("TOPSECRET123", html)


class AxesDisabledTests(TestCase):
    @override_settings(AXES_ENABLED=False)
    def test_block_hidden(self) -> None:
        self.client.force_login(UserFactory(username="staff", is_staff=True, is_superuser=True))
        html = self.client.get("/admin/status/").content.decode()
        self.assertNotIn("Brute-force protection", html)
