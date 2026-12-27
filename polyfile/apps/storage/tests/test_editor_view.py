"""The standalone text-file editor page: access rules and embedded node data."""

import tempfile
import uuid

from django.test import Client, TestCase
from django.urls import reverse
from django.utils import timezone

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
    NodeAccessGrantFactory,
    use_storage,
)
from polyfile.apps.storage.models import FsNode, NodeAccessGrant
from polyfile.contrib.backends.file_system_backend.backend import FileSystemBackend
from polyfile.contrib.backends.utils import get_storage_path


class EditorViewTests(TestCase):
    """``/editor/<uuid>/`` serves the editor page for active file nodes only."""

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.enterContext(
            use_storage(
                self.temp_dir.name,
                backend=get_storage_path(FileSystemBackend),
            ),
        )
        self.owner = UserFactory()
        self.stranger = UserFactory()
        self.file = FsNodeFileFactory(
            owner=self.owner,
            name="notes.txt",
            object_key="notes.txt",
            size=42,
            mime_type="text/plain",
        )
        self.client.force_login(self.owner)

    @property
    def url(self) -> str:
        return reverse("editor_page", kwargs={"node_id": self.file.pk})

    def test_anonymous_user_is_redirected_to_login(self) -> None:
        response = Client().get(self.url)

        self.assertEqual(response.status_code, 302)
        self.assertIn(reverse("accounts-login"), response["Location"])

    def test_missing_node_is_404(self) -> None:
        response = self.client.get(
            reverse("editor_page", kwargs={"node_id": uuid.uuid4()}),
        )

        self.assertEqual(response.status_code, 404)

    def test_directory_is_404(self) -> None:
        directory = FsNodeDirectoryFactory(owner=self.owner)

        response = self.client.get(
            reverse("editor_page", kwargs={"node_id": directory.pk}),
        )

        self.assertEqual(response.status_code, 404)

    def test_symlink_is_404(self) -> None:
        target = FsNodeDirectoryFactory(owner=self.owner)
        link = FsNodeDirectoryFactory(
            owner=self.owner,
            type=FsNode.TypeChoices.SYMLINK,
            link_target=target,
            mime_type=FsNode.SYMLINK_MIME_TYPE,
        )

        response = self.client.get(
            reverse("editor_page", kwargs={"node_id": link.pk}),
        )

        self.assertEqual(response.status_code, 404)

    def test_trashed_file_is_404(self) -> None:
        self.file.trashed_at = timezone.now()
        self.file.save(update_fields=["trashed_at"])

        response = self.client.get(self.url)

        self.assertEqual(response.status_code, 404)

    def test_foreign_file_without_access_is_403(self) -> None:
        self.client.force_login(self.stranger)

        response = self.client.get(self.url)

        self.assertEqual(response.status_code, 403)

    def test_grant_recipient_opens_the_page(self) -> None:
        NodeAccessGrantFactory(
            node=self.file,
            user=self.stranger,
            role=NodeAccessGrant.Role.VIEWER,
            state=NodeAccessGrant.State.ACCEPTED,
            created_by=self.owner,
        )
        self.client.force_login(self.stranger)

        response = self.client.get(self.url)

        self.assertEqual(response.status_code, 200)

    def test_own_file_renders_the_page_with_node_data(self) -> None:
        response = self.client.get(self.url)

        self.assertEqual(response.status_code, 200)
        editor_data = response.context["editor_data"]
        self.assertEqual(editor_data["node_id"], str(self.file.pk))
        self.assertEqual(editor_data["name"], "notes.txt")
        self.assertEqual(editor_data["size"], 42)
        self.assertEqual(
            editor_data["download_url"],
            reverse("download_file", kwargs={"pk": self.file.pk}),
        )
        self.assertContains(response, 'id="editor-data"')
        self.assertContains(response, "notes.txt")
        # The editor posts back through the CSRF-protected API.
        self.assertIn("csrftoken", response.cookies)