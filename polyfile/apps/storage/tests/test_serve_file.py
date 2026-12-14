"""Serving a node whose physical object vanished must not crash with a 500."""

import tempfile

from django.test import TestCase
from django.urls import reverse

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage.factories import FsNodeFileFactory, use_storage
from polyfile.contrib.backends.file_system_backend.backend import FileSystemBackend
from polyfile.contrib.backends.utils import get_storage_path


class ServeMissingObjectTests(TestCase):
    """A complete DB row without its object file on disk answers with 404."""

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.enterContext(
            use_storage(
                self.temp_dir.name,
                backend=get_storage_path(FileSystemBackend),
            ),
        )
        self.user = UserFactory()
        # Metadata present, but the object file was removed by an external cleanup.
        self.node = FsNodeFileFactory(owner=self.user, object_key="missing.bin")

    def test_download_renders_html_error_page(self) -> None:
        self.client.force_login(self.user)

        response = self.client.get(
            reverse("download_file", args=[self.node.pk]),
            HTTP_ACCEPT="text/html",
        )

        self.assertEqual(response.status_code, 404)
        content = response.content.decode()
        self.assertIn("File content is no longer available", content)
        self.assertIn("Return to your files", content)

    def test_download_returns_json_for_api_clients(self) -> None:
        self.client.force_login(self.user)

        response = self.client.get(
            reverse("download_file", args=[self.node.pk]),
            HTTP_ACCEPT="application/json",
        )

        self.assertEqual(response.status_code, 404)
        data = response.json()
        self.assertEqual(data["error_id"], "NotFound")