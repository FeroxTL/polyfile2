from django.test import TestCase
from django.urls import reverse

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.accounts.models import UserSettings
from polyfile.apps.storage.factories import FsNodeDirectoryFactory, StorageFactory


class FsNodeBrowseInitialNodeTests(TestCase):
    """The embedded initial node lets the first page load use the node UUID."""

    def setUp(self) -> None:
        self.storage = StorageFactory()
        self.user = UserFactory(storage=self.storage)
        self.root = FsNodeDirectoryFactory(name="root", owner=self.user, storage=self.storage)
        self.sub = FsNodeDirectoryFactory(
            name="sub", owner=self.user, storage=self.storage, parent=self.root,
        )
        self.client.force_login(self.user)

    def get_initial_fs_node(self, path: str) -> dict:
        response = self.client.get(reverse("fs_node_browse", kwargs={"path": path}))
        self.assertEqual(response.status_code, 200)
        return response.context["initial_fs_node"]

    def test_embeds_the_node_id_for_a_directory(self) -> None:
        initial_fs_node = self.get_initial_fs_node("/root/sub/")

        self.assertEqual(initial_fs_node["node_id"], str(self.sub.pk))
        self.assertEqual(initial_fs_node["path"], "/root/sub/")

    def test_has_no_node_id_for_the_virtual_root(self) -> None:
        self.assertIsNone(self.get_initial_fs_node("/")["node_id"])

    def test_has_no_node_id_for_a_missing_path(self) -> None:
        self.assertIsNone(self.get_initial_fs_node("/missing/")["node_id"])

    def test_template_embeds_initial_fs_node_json(self) -> None:
        response = self.client.get(reverse("fs_node_browse", kwargs={"path": "/root/"}))
        self.assertContains(response, 'id="initial-fs-node"')
        self.assertContains(response, str(self.root.pk))

    def test_context_includes_color_mode(self) -> None:
        """Context should include color_mode from UserSettings."""
        response = self.client.get(reverse("fs_node_browse", kwargs={"path": "/root/"}))

        self.assertEqual(response.status_code, 200)
        # Default color_mode is 'auto'
        self.assertEqual(response.context["user_color_mode"], "auto")

    def test_context_includes_custom_color_mode(self) -> None:
        """Context should reflect user's custom color_mode setting."""
        # Create settings object (normally done lazily by API)
        settings_obj, _created = UserSettings.objects.get_or_create(user=self.user)
        settings_obj.color_mode = "dark"
        settings_obj.save()

        response = self.client.get(reverse("fs_node_browse", kwargs={"path": "/root/"}))

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.context["user_color_mode"], "dark")


class FsNodeBrowseAuthTests(TestCase):
    def test_anonymous_users_are_redirected_to_login(self) -> None:
        response = self.client.get(reverse("fs_node_browse", kwargs={"path": "/"}))

        self.assertEqual(response.status_code, 302)
