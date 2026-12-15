"""Tests for deleting storage nodes through the Django admin site.

Single-node deletion goes through ``delete_model`` → ``FsNode.delete()``, which
also removes the physical object stored on disk. Bulk deletion uses
``queryset.delete()`` and never runs that override, so objects are left behind
until a worker purge runs.
"""

import io
import tempfile
from pathlib import Path
from unittest.mock import patch

from django.test import TestCase
from django.urls import reverse

from polyfile.apps.accounts.models import User
from polyfile.apps.storage.factories import FsNodeFileFactory, use_storage
from polyfile.apps.storage.handler import fs_storages
from polyfile.apps.storage.models import FsNode

LOCAL_FS_BACKEND = "polyfile.contrib.backends.file_system_backend.backend.FileSystemBackend"


class FsNodeAdminDeleteTests(TestCase):
    """Single-node admin deletion must take the node and its object with it."""

    OBJECT_KEY = "2026/01/01/report.txt"

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.storage_key = self.enterContext(
            use_storage(self.temp_dir.name, backend=LOCAL_FS_BACKEND),
        )

        # A real physical object under the node's key, so deletion is verifiable.
        fs_storages[self.storage_key].save(self.OBJECT_KEY, io.BytesIO(b"physical content"))

        self.superuser = User.objects.create_superuser("admin", "admin@example.com", "password")
        self.client.force_login(self.superuser)
        self.node = FsNodeFileFactory(
            name="report.txt",
            object_key=self.OBJECT_KEY,
            owner=self.superuser,
        )

    @property
    def physical_path(self) -> Path:
        return Path(self.temp_dir.name, *self.OBJECT_KEY.split("/"))

    def _delete_url(self) -> str:
        return reverse("admin:storage_fsnode_delete", args=[self.node.pk])

    def test_admin_delete_removes_row_and_physical_object(self) -> None:
        # The confirmation page renders before anything is deleted.
        self.assertEqual(self.client.get(self._delete_url()).status_code, 200)

        # The real admin form posts {"post": "yes"}; delete_model calls obj.delete(),
        # which deletes the object first and then the row.
        response = self.client.post(self._delete_url(), {"post": "yes"})
        self.assertEqual(response.status_code, 302)

        self.assertFalse(FsNode.objects.filter(pk=self.node.pk).exists())
        self.assertFalse(self.physical_path.exists())

    def test_failed_backend_delete_keeps_node_and_object_for_retry(self) -> None:
        """File first, row second: a backend failure leaves the node intact."""
        backend = fs_storages[self.storage_key]

        with patch.object(backend, "delete", side_effect=OSError("backend unavailable")), self.assertRaises(OSError):
            self.client.post(self._delete_url(), {"post": "yes"})

        # The row and the object both survived; retrying once the backend is
        # healthy completes the deletion (deletes ignore missing objects).
        self.assertTrue(FsNode.objects.filter(pk=self.node.pk).exists())
        self.assertTrue(self.physical_path.exists())

        self.client.post(self._delete_url(), {"post": "yes"})

        self.assertFalse(FsNode.objects.filter(pk=self.node.pk).exists())
        self.assertFalse(self.physical_path.exists())


class FsNodeAdminBulkDeleteTests(TestCase):
    """Bulk deletion goes through ``queryset.delete()`` and never runs the model
    override, so the physical object is left behind until a worker purge runs."""

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        storage_key = self.enterContext(
            use_storage(self.temp_dir.name, backend=LOCAL_FS_BACKEND),
        )
        fs_storages[storage_key].save("2026/01/01/report.txt", io.BytesIO(b"physical"))

        self.superuser = User.objects.create_superuser("admin", "admin@example.com", "password")
        self.client.force_login(self.superuser)
        self.node = FsNodeFileFactory(
            name="report.txt",
            object_key="2026/01/01/report.txt",
            owner=self.superuser,
        )

    def test_bulk_delete_removes_row_only(self) -> None:
        """Bulk deletion mirrors what the admin UI submits: action chosen with
        the hidden ``index`` field (phase 1), then the confirmation form (phase
        2, no ``index``). ``queryset.delete()`` never runs the model override."""
        url = reverse("admin:storage_fsnode_changelist")

        # Checkboxes in the changelist are named ``_selected_action``
        # (``helpers.ACTION_CHECKBOX_NAME``); selecting them posts that field
        # together with the hidden ``index`` page field.
        phase1 = self.client.post(
            url,
            data={
                "action": "delete_selected",
                "_selected_action": [str(self.node.pk)],
                "index": "0",
            },
        )
        self.assertEqual(phase1.status_code, 200)
        # Phase 1 must land on the confirmation page, not the plain list.
        self.assertIn('name="post"', phase1.content.decode(errors="replace"))

        # The confirmation form re-submits the selected keys and post=yes;
        # success redirects back to the changelist.
        response = self.client.post(
            url,
            data={
                "action": "delete_selected",
                "_selected_action": [str(self.node.pk)],
                "post": "yes",
            },
        )
        self.assertEqual(response.status_code, 302)

        # The row is gone...
        self.assertFalse(FsNode.objects.filter(pk=self.node.pk).exists())
        # ...but the override never ran, so the object stays until purge.
        self.assertTrue(Path(self.temp_dir.name, "2026", "01", "01", "report.txt").exists())