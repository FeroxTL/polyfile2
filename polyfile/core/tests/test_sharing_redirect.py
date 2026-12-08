from django.urls import reverse

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    StorageFactory,
)
from polyfile.apps.storage.models import FsNode, NodeAccessGrant
from polyfile.core.tests.utils import JsonApiTestCase


class SharingFolderRedirectTests(JsonApiTestCase):
    """Legacy /sharing/folders/<uuid> links resolve into the /files tree."""

    def setUp(self):
        self.storage = StorageFactory()
        self.owner = UserFactory(storage=self.storage)
        self.recipient = UserFactory(storage=self.storage)
        self.target = FsNodeDirectoryFactory(
            name="shared-root", owner=self.owner, storage=self.storage,
        )

    def _offer_and_accept(self):
        self.client.force_login(self.owner)
        response = self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": self.target.pk}),
            data={"user_id": self.recipient.pk, "role": "viewer"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        grant_id = response.json()["id"]
        self.client.force_login(self.recipient)
        accept = self.client.post(reverse(
            "node_access_grant_action",
            kwargs={"grant_id": grant_id, "action": "accept"},
        ))
        self.assertEqual(accept.status_code, 200, accept.content)
        return NodeAccessGrant.objects.get(pk=grant_id)

    def test_redirects_to_the_alias_path(self):
        grant = self._offer_and_accept()
        alias = FsNode.objects.get(pk=grant.link_node_id)

        self.client.force_login(self.recipient)
        response = self.client.get(
            reverse("sharing_dashboard_folder", kwargs={"node_id": self.target.pk}),
        )

        self.assertEqual(response.status_code, 302)
        self.assertEqual(response["Location"], f"/files/{alias.name}")

    def test_redirects_to_the_folders_list_without_an_alias(self):
        other_dir = FsNodeDirectoryFactory(
            name="unshared", owner=self.owner, storage=self.storage,
        )
        self.client.force_login(self.recipient)
        response = self.client.get(
            reverse("sharing_dashboard_folder", kwargs={"node_id": other_dir.pk}),
        )

        self.assertEqual(response.status_code, 302)
        self.assertEqual(response["Location"], reverse("sharing_dashboard_folders"))

    def test_requires_login(self):
        response = self.client.get(
            reverse("sharing_dashboard_folder", kwargs={"node_id": self.target.pk}),
        )
        self.assertEqual(response.status_code, 302)
        self.assertIn("login", response["Location"])
