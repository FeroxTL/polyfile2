import io
import tempfile

from django.test import TestCase, override_settings
from django.urls import reverse

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.accounts.models import User
from polyfile.apps.quota.services import calculate_usage
from polyfile.apps.share.models import SharedNode
from polyfile.apps.storage.copy_service import copy_fs_node
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
    use_storage,
)
from polyfile.apps.storage.handler import fs_storages
from polyfile.apps.storage.models import (
    FsNode,
    NodeAccessGrant,
)
from polyfile.contrib.backends.file_system_backend.backend import FileSystemBackend
from polyfile.contrib.backends.utils import get_storage_path


class CopyFsNodeTests(TestCase):
    """Copy duplicates rows and physical objects; bytes never move."""

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.storage = self.enterContext(
            use_storage(self.temp_dir.name, backend=get_storage_path(FileSystemBackend))
        )

        self.owner = UserFactory()
        self.recipient = UserFactory()
        self.target = self._make_tree()

    def _make_tree(self) -> FsNode:
        target = self._dir("shared-root", owner=self.owner)
        subdir = self._dir("nested", owner=self.owner, parent=target)
        self._file("report.txt", b"hello", owner=self.owner, parent=target)
        self._file("deep.txt", b"deep bytes", owner=self.owner, parent=subdir)
        return target

    def _dir(self, name: str, *, owner: User, parent: FsNode | None = None) -> FsNode:
        return FsNodeDirectoryFactory(name=name, owner=owner, parent=parent)

    def _file(
        self, name: str, content: bytes, *, owner: User, parent: FsNode | None = None,
    ) -> FsNode:
        node = FsNodeFileFactory(
            name=name, owner=owner, parent=parent,
            size=len(content), mime_type="text/plain", object_key="",
        )
        fs_storages[self.storage].save(f"src/{node.pk}-{name}", io.BytesIO(content))
        node.object_key = f"src/{node.pk}-{name}"
        node.save(update_fields=("object_key",))
        return node

    def _accept_share(
        self, node: FsNode | None = None, *, role: str = "viewer",
    ) -> NodeAccessGrant:
        self.client.force_login(self.owner)
        response = self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": (node or self.target).pk}),
            data={"user_id": self.recipient.pk, "role": role},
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

    def _object_content(self, node: FsNode) -> bytes:
        with fs_storages[node.storage_key].open(node.object_key, "rb") as handle:
            return handle.read()

    def test_recipient_copies_shared_folder_to_their_root(self) -> None:
        self._accept_share()

        self.client.force_login(self.recipient)
        response = self.client.post(
            reverse("fs_node_copy", kwargs={"node_id": self.target.pk}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)

        copy = FsNode.objects.get(pk=response.json()["id"])
        self.assertEqual(copy.owner_id, self.recipient.pk)
        self.assertIsNone(copy.parent_id)
        # The recipient's alias occupies "shared-root" at their root, so the
        # copy lands as the next free name.
        self.assertEqual(copy.name, "shared-root (1)")
        self.assertEqual(copy.type, FsNode.TypeChoices.DIRECTORY)

        # The whole subtree was duplicated (symlink-less, fresh rows).
        copy_children = {
            child.name: child
            for child in FsNode.objects.filter(parent=copy)
        }
        self.assertEqual(set(copy_children), {"nested", "report.txt"})
        nested_copy = FsNode.objects.get(
            parent=copy, name="nested",
        )
        self.assertEqual(
            FsNode.objects.filter(parent=nested_copy).get().name,
            "deep.txt",
        )

        # Bytes were duplicated, not re-pointed: the source objects survive.
        source_file = FsNode.objects.get(parent=self.target, name="report.txt")
        copied_file = copy_children["report.txt"]
        self.assertNotEqual(copied_file.object_key, source_file.object_key)
        self.assertEqual(self._object_content(copied_file), b"hello")
        self.assertEqual(self._object_content(source_file), b"hello")
        self.assertEqual(copied_file.size, source_file.size)
        self.assertEqual(copied_file.md5, source_file.md5)

        # The copy carries no share state.
        self.assertFalse(SharedNode.objects.filter(root_fs_node=copy).exists())
        self.assertFalse(NodeAccessGrant.objects.filter(node=copy).exists())

    @override_settings(POLYFILE_QUOTA_ENABLED=True)
    def test_copy_charges_the_destination_owner_quota(self) -> None:
        from polyfile.apps.quota.factories import (
            QuotaPolicyFactory,
            UserQuotaOverrideFactory,
        )
        from polyfile.apps.quota.models import QuotaUsage

        policy = QuotaPolicyFactory(max_nodes=4, max_bytes=1000)
        # The source tree holds 4 nodes / 15 bytes; the copy charges the
        # destination owner, not the source owner.
        UserQuotaOverrideFactory(user=self.recipient, policy=policy)
        self._accept_share()

        self.client.force_login(self.recipient)
        response = self.client.post(
            reverse("fs_node_copy", kwargs={"node_id": self.target.pk}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)

        usage = QuotaUsage.objects.get(user=self.recipient)
        self.assertEqual((usage.used_nodes, usage.used_bytes), (4, 15))

    @override_settings(POLYFILE_QUOTA_ENABLED=True)
    def test_full_quota_rolls_the_copy_back(self) -> None:
        from polyfile.apps.quota.factories import (
            QuotaPolicyFactory,
            UserQuotaOverrideFactory,
        )

        policy = QuotaPolicyFactory(max_nodes=2, max_bytes=1000)
        UserQuotaOverrideFactory(user=self.recipient, policy=policy)
        self._accept_share()

        self.client.force_login(self.recipient)
        response = self.client.post(
            reverse("fs_node_copy", kwargs={"node_id": self.target.pk}),
            content_type="application/json",
        )
        self.assertGreaterEqual(response.status_code, 400, response.content)
        self.assertFalse(
            FsNode.objects.filter(owner=self.recipient, name__startswith="shared-root")
            .exclude(type=FsNode.TypeChoices.SYMLINK).exists(),
        )
        used_bytes, used_nodes = calculate_usage(self.recipient.pk)
        # Only the alias remains (it is quota-free); nothing was half-copied.
        self.assertEqual((used_bytes, used_nodes), (0, 0))

    def test_copy_into_the_own_subtree_is_rejected(self) -> None:
        subdir = FsNode.objects.get(parent=self.target, name="nested")
        self.client.force_login(self.owner)
        response = self.client.post(
            reverse("fs_node_copy", kwargs={"node_id": self.target.pk}),
            data={"parent_id": subdir.pk},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400, response.content)
        self.assertIn("own subtree", response.json()["detail"])

    def test_copy_of_a_shared_folder_link_is_rejected(self) -> None:
        self._accept_share()
        alias = NodeAccessGrant.objects.get(node=self.target).link_node

        self.client.force_login(self.recipient)
        response = self.client.post(
            reverse("fs_node_copy", kwargs={"node_id": alias.pk}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400, response.content)
        self.assertIn("links", response.json()["detail"])

    def test_foreign_node_without_access_is_not_found(self) -> None:
        self.client.force_login(self.recipient)
        response = self.client.post(
            reverse("fs_node_copy", kwargs={"node_id": self.target.pk}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 404)

    def test_service_copy_skips_shared_folder_links(self) -> None:
        self._accept_share()
        own_folder = self._dir("keep", owner=self.recipient)
        self._dir("notes", owner=self.recipient, parent=own_folder)
        alias = NodeAccessGrant.objects.get(node=self.target).link_node
        alias.parent = own_folder
        alias.save(update_fields=("parent",))

        copy = copy_fs_node(self.recipient, own_folder.pk)
        names = set(FsNode.objects.filter(parent=copy).values_list("name", flat=True))
        self.assertEqual(names, {"notes"})
        self.assertFalse(
            FsNode.objects.filter(parent=copy, type=FsNode.TypeChoices.SYMLINK).exists(),
        )


