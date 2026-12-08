"""Phase 2: mutations and navigation across the shared-folder alias boundary."""

from django.test import override_settings
from django.urls import reverse
from django.utils import timezone

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.quota.services import calculate_usage
from polyfile.apps.share.factories import SharedNodeFactory
from polyfile.apps.storage import trash_service
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
    StorageFactory,
)
from polyfile.apps.storage.models import FsNode, NodeAccessGrant
from polyfile.core.tests.utils import JsonApiTestCase


class AliasTestBase(JsonApiTestCase):
    """Owner A shares a folder; recipient B gets an alias in their root."""

    def setUp(self):
        self.storage = StorageFactory()
        self.owner = UserFactory(storage=self.storage)
        self.recipient = UserFactory(storage=self.storage)
        self.target = FsNodeDirectoryFactory(
            name="shared-root", owner=self.owner, storage=self.storage,
        )
        self.subdir = FsNodeDirectoryFactory(
            name="nested", owner=self.owner, storage=self.storage, parent=self.target,
        )
        self.file = FsNodeFileFactory(
            name="report.txt", owner=self.owner, storage=self.storage,
            parent=self.target, size=10, mime_type="text/plain",
        )
        self.alias = self.accept_share()

    def offer(self, node=None, *, role="editor"):
        self.client.force_login(self.owner)
        response = self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": (node or self.target).pk}),
            data={"user_id": self.recipient.pk, "role": role},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        return response.json()["id"]

    def accept_offer(self, grant_id):
        self.client.force_login(self.recipient)
        response = self.client.post(reverse(
            "node_access_grant_action",
            kwargs={"grant_id": grant_id, "action": "accept"},
        ))
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def accept_share(self, node=None, *, role="editor") -> FsNode:
        grant_id = self.offer(node=node, role=role)
        self.accept_offer(grant_id)
        grant = NodeAccessGrant.objects.get(pk=grant_id)
        grant.refresh_from_db()
        self.assertIsNotNone(grant.link_node)
        return grant.link_node


class AliasListingTests(AliasTestBase):
    def test_alias_by_id_lists_target_children(self):
        self.client.force_login(self.recipient)
        response = self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.alias.pk}),
        )
        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()
        self.assertEqual(data["current"]["id"], str(self.alias.pk))
        self.assertEqual(data["current"]["link_target_id"], str(self.target.pk))
        self.assertEqual(data["current"]["link_state"], "ok")
        self.assertEqual(data["current"]["access"]["is_link"], True)
        self.assertEqual(data["current"]["access"]["role"], "editor")
        self.assertEqual(
            [child["name"] for child in data["children"]],
            ["nested", "report.txt"],
        )

    def test_alias_by_path_and_deeper_navigation(self):
        self.client.force_login(self.recipient)

        alias_page = self.client.get(reverse("fs_node"), {"path": "/shared-root"})
        self.assertEqual(alias_page.status_code, 200, alias_page.content)
        self.assertEqual(alias_page.json()["current"]["id"], str(self.alias.pk))

        deeper = self.client.get(
            reverse("fs_node"), {"path": "/shared-root/nested"},
        )
        self.assertEqual(deeper.status_code, 200, deeper.content)
        data = deeper.json()
        self.assertEqual(data["current"]["id"], str(self.subdir.pk))
        # Access is resolved through the shared target; role/is_shared capture
        # that (the access root is internal, no longer part of the payload).
        self.assertEqual(data["current"]["access"]["is_shared"], True)
        self.assertEqual(
            data["ancestors"],
            [{"id": str(self.alias.pk), "name": self.alias.name}],
        )

    def test_access_can_write_reflects_the_share_role_on_alias_rows(self):
        docs = FsNodeDirectoryFactory(
            name="Docs", owner=self.recipient, storage=self.storage,
        )
        FsNodeFileFactory(
            name="notes.txt", owner=self.recipient, storage=self.storage, parent=docs,
        )
        self.alias.parent = docs
        self.alias.save(update_fields=("parent",))

        self.client.force_login(self.recipient)
        response = self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": docs.pk}),
        )
        self.assertEqual(response.status_code, 200, response.content)
        rows = {row["name"]: row for row in response.json()["children"]}
        # ``access.can_write`` is the only write flag alias rows carry.
        self.assertTrue(
            rows[self.alias.name]["access"]["can_write"],
        )
        # A link is never a sharing root: no nested grants or public links.
        self.assertFalse(rows[self.alias.name]["access"]["can_manage_access"])
        self.assertFalse(
            rows[self.alias.name]["access"]["can_manage_public_link"],
        )
        # A plain node has no link fields, but capabilities still answer.
        self.assertIsNone(rows["notes.txt"]["link_target_id"])
        self.assertTrue(rows["notes.txt"]["access"]["can_write"])

        # A view-only grant disables the destination for the recipient.
        grant = NodeAccessGrant.objects.get(node=self.target, user=self.recipient)
        grant.role = NodeAccessGrant.Role.VIEWER
        grant.save(update_fields=("role",))
        response = self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": docs.pk}),
        )
        rows = {row["name"]: row for row in response.json()["children"]}
        self.assertFalse(
            rows[self.alias.name]["access"]["can_write"],
        )

    def test_alias_nested_in_own_folder_keeps_breadcrumbs(self):
        docs = FsNodeDirectoryFactory(
            name="Docs", owner=self.recipient, storage=self.storage,
        )
        self.alias.parent = docs
        self.alias.save(update_fields=("parent",))

        self.client.force_login(self.recipient)
        response = self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.alias.pk}),
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(
            response.json()["ancestors"],
            [{"id": str(docs.pk), "name": "Docs"}],
        )

        deeper = self.client.get(
            reverse("fs_node"), {"path": "/Docs/shared-root/nested"},
        )
        self.assertEqual(deeper.status_code, 200, deeper.content)
        self.assertEqual(deeper.json()["current"]["id"], str(self.subdir.pk))

    def test_broken_alias_lists_empty(self):
        FsNode.objects.filter(pk=self.alias.pk).update(link_target=None)
        self.client.force_login(self.recipient)
        response = self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.alias.pk}),
        )
        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()
        self.assertEqual(data["current"]["link_state"], "broken")
        self.assertEqual(data["children"], [])
        self.assertIsNone(data["current"]["access"])

    def test_shared_with_count_is_owner_only_intel(self):
        self.client.force_login(self.owner)
        owner_page = self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.target.pk}),
        )
        self.assertEqual(owner_page.status_code, 200)
        self.assertEqual(
            owner_page.json()["current"]["shared_with_count"],
            1,
        )

        # A pending offer does not count as shared yet.
        self.offer()
        owner_page = self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.target.pk}),
        )
        self.assertEqual(owner_page.json()["current"]["shared_with_count"], 1)

        self.client.force_login(self.recipient)
        recipient_page = self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.target.pk}),
        )
        self.assertIsNone(recipient_page.json()["current"]["shared_with_count"])

    def test_path_beyond_grant_scope_is_not_found(self):
        FsNodeDirectoryFactory(
            name="outside", owner=self.owner, storage=self.storage,
        )
        self.client.force_login(self.recipient)
        response = self.client.get(
            reverse("fs_node"), {"path": "/shared-root/outside"},
        )
        self.assertEqual(response.status_code, 404)
        # Sanity: the same name at the owner's root level is invisible too.
        response = self.client.get(reverse("fs_node"), {"path": "/outside"})
        self.assertEqual(response.status_code, 404)


class AliasMutationTests(AliasTestBase):
    def test_editor_creates_directory_via_alias(self):
        self.client.force_login(self.recipient)
        response = self.client.post(
            reverse("fs_node_mkdir"),
            data={"parent_id": self.alias.pk, "name": "new-dir"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        node = FsNode.active.get(pk=response.json()["id"])
        self.assertEqual(node.owner_id, self.owner.pk)
        self.assertEqual(node.parent_id, self.target.pk)
        self.assertEqual(node.storage_id, self.owner.storage_id)

    def test_accept_creates_unique_alias_names(self):
        second_root = FsNodeDirectoryFactory(
            name="container", owner=self.owner, storage=self.storage,
        )
        duplicate = FsNodeDirectoryFactory(
            name="shared-root", owner=self.owner, storage=self.storage,
            parent=second_root,
        )
        self.accept_share(node=duplicate)
        alias_names = set(
            FsNode.objects.filter(
                owner=self.recipient, type=FsNode.TypeChoices.SYMLINK,
            ).values_list("name", flat=True)
        )
        self.assertEqual(
            alias_names,
            {"shared-root", "shared-root (1)"},
        )

    @override_settings(POLYFILE_QUOTA_ENABLED=True)
    def test_editor_upload_charges_owner_quota(self):
        from polyfile.apps.quota.factories import (
            QuotaPolicyFactory,
            UserQuotaOverrideFactory,
        )
        from polyfile.apps.quota.models import QuotaUsage

        # A zero-node quota for the recipient must not block the upload:
        # slots are consumed from the folder owner.
        policy = QuotaPolicyFactory(max_nodes=0, max_bytes=1000)
        UserQuotaOverrideFactory(user=self.recipient, policy=policy)
        self.client.force_login(self.recipient)
        response = self.client.post(
            reverse("fs_node_touch"),
            data={"parent_id": self.alias.pk, "name": "upload.txt"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertIn("upload_url", response.json())
        self.assertIsNone(
            QuotaUsage.objects.filter(user=self.recipient).first(),
        )
        self.assertEqual(QuotaUsage.objects.get(user=self.owner).used_nodes, 1)

        # The owner's own quota is enforced: with 1 node already used and a
        # zero-node policy, the next creation fails and rolls back.
        UserQuotaOverrideFactory(user=self.owner, policy=policy)
        response = self.client.post(
            reverse("fs_node_touch"),
            data={"parent_id": self.alias.pk, "name": "second.txt"},
            content_type="application/json",
        )
        self.assertGreaterEqual(response.status_code, 400, response.content)
        self.assertFalse(
            FsNode.active.filter(name="second.txt", owner=self.owner).exists(),
        )

    def test_viewer_writes_via_alias_are_denied(self):
        other_dir = FsNodeDirectoryFactory(
            name="viewer-only", owner=self.owner, storage=self.storage,
        )
        self.client.force_login(self.owner)
        viewer_grant = self.offer(node=other_dir, role="viewer")
        self.accept_offer(viewer_grant)
        alias = NodeAccessGrant.objects.get(pk=viewer_grant).link_node
        self.client.force_login(self.recipient)
        response = self.client.post(
            reverse("fs_node_mkdir"),
            data={"parent_id": alias.pk, "name": "nope"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 403)

    def test_rename_alias_keeps_target_name(self):
        self.client.force_login(self.recipient)
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": self.alias.pk}),
            data={"name": "MyLink"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.alias.refresh_from_db()
        self.target.refresh_from_db()
        self.assertEqual(self.alias.name, "MyLink")
        self.assertEqual(self.target.name, "shared-root")

    def test_editor_renames_inside_share_and_viewer_is_denied(self):
        self.client.force_login(self.recipient)
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": self.file.pk}),
            data={"name": "renamed.txt"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.file.refresh_from_db()
        self.assertEqual(self.file.name, "renamed.txt")

        # A viewer grant on a foreign subtree can not rename anything in it.
        readonly = FsNodeDirectoryFactory(
            name="readonly", owner=self.owner, storage=self.storage,
        )
        guarded = FsNodeDirectoryFactory(
            name="docs", owner=self.owner, storage=self.storage, parent=readonly,
        )
        self.client.force_login(self.owner)
        viewer_grant = self.offer(node=readonly, role="viewer")
        self.accept_offer(viewer_grant)
        self.client.force_login(self.recipient)
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": guarded.pk}),
            data={"name": "nope"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 403)

    def test_editor_moves_within_share(self):
        self.client.force_login(self.recipient)
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": self.file.pk}),
            data={"parent_id": self.subdir.pk},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.file.refresh_from_db()
        self.assertEqual(self.file.parent_id, self.subdir.pk)
        self.assertEqual(self.file.owner_id, self.owner.pk)

    def test_move_own_file_into_alias_transfers_ownership(self):
        own_file = FsNodeFileFactory(
            name="mine.txt", owner=self.recipient, storage=self.storage,
        )
        self.client.force_login(self.recipient)
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": own_file.pk}),
            data={"parent_id": self.alias.pk},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        own_file.refresh_from_db()
        self.assertEqual(own_file.owner_id, self.owner.pk)
        self.assertEqual(own_file.parent_id, self.target.pk)

    def test_move_shared_file_out_to_own_root_transfers_back(self):
        self.client.force_login(self.recipient)
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": self.file.pk}),
            data={"parent_id": None},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.file.refresh_from_db()
        self.assertEqual(self.file.owner_id, self.recipient.pk)
        self.assertIsNone(self.file.parent_id)

    def test_move_alias_into_share_is_rejected(self):
        self.client.force_login(self.recipient)
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": self.alias.pk}),
            data={"parent_id": self.target.pk},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("shared folder link", response.json()["detail"])

    def test_move_folder_with_alias_into_share_lifts_the_link(self):
        folder = FsNodeDirectoryFactory(
            name="keep", owner=self.recipient, storage=self.storage,
        )
        self.alias.parent = folder
        self.alias.save(update_fields=("parent",))
        alias_name = self.alias.name
        # The lifted link must not collide with a root node of the same name.
        FsNodeFileFactory(
            name=alias_name, owner=self.recipient, storage=self.storage,
        )

        self.client.force_login(self.recipient)
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": folder.pk}),
            data={"parent_id": self.alias.pk},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        folder.refresh_from_db()
        self.alias.refresh_from_db()
        # The folder changed hands; the link stayed in the recipient's tree.
        self.assertEqual(folder.owner_id, self.owner.pk)
        self.assertEqual(folder.parent_id, self.target.pk)
        self.assertIsNone(self.alias.parent_id)
        self.assertEqual(self.alias.owner_id, self.recipient.pk)
        self.assertEqual(self.alias.name, f"{alias_name} (1)")

    def test_move_root_folder_into_a_share_named_like_it(self):
        # Root names are unique per owner: changing the owner of a folder that
        # still sits in the mover's root would collide with the destination
        # owner's own root folder of the same name.
        FsNodeDirectoryFactory(
            name="mine", owner=self.owner, storage=self.storage,
        )
        folder = FsNodeDirectoryFactory(
            name="mine", owner=self.recipient, storage=self.storage,
        )
        file = FsNodeFileFactory(
            name="inner.txt", owner=self.recipient, storage=self.storage,
            parent=folder, size=10,
        )

        self.client.force_login(self.recipient)
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": folder.pk}),
            data={"parent_id": self.target.pk},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        folder.refresh_from_db()
        file.refresh_from_db()
        self.assertEqual(folder.owner_id, self.owner.pk)
        self.assertEqual(folder.parent_id, self.target.pk)
        self.assertEqual(file.owner_id, self.owner.pk)
        self.assertEqual(file.parent_id, folder.pk)
        self.assertEqual(calculate_usage(self.recipient.pk), (0, 0))

    def test_move_folder_with_the_movers_own_trash_into_share(self):
        folder = FsNodeDirectoryFactory(
            name="messy", owner=self.recipient, storage=self.storage,
        )
        trashed = FsNodeFileFactory(
            name="old.txt", owner=self.recipient, storage=self.storage,
            parent=folder, size=10,
        )
        trash_service.trash_fs_node(self.recipient, trashed.pk)

        self.client.force_login(self.recipient)
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": folder.pk}),
            data={"parent_id": self.alias.pk},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        folder.refresh_from_db()
        trashed.refresh_from_db()
        self.assertEqual(folder.owner_id, self.owner.pk)
        self.assertEqual(folder.parent_id, self.target.pk)
        # The trash entry never changes hands: it stays with its author and
        # is detached to their root instead of following the folder.
        self.assertEqual(trashed.owner_id, self.recipient.pk)
        self.assertEqual(trashed.trashed_by_id, self.recipient.pk)
        self.assertIsNone(trashed.parent_id)
        self.assertIn(
            trashed.pk,
            [entry.pk for entry in trash_service.get_trash_roots(self.recipient)],
        )
        self.assertNotIn(
            trashed.pk,
            [entry.pk for entry in trash_service.get_trash_roots(self.owner)],
        )
        # Only the live folder moved its quota; the trash entry stayed.
        self.assertEqual(calculate_usage(self.recipient.pk), (10, 1))
        self.assertEqual(calculate_usage(self.owner.pk)[1], 4)
        # Restore lands at the author's root: the old folder changed hands.
        restored = trash_service.restore_fs_node(self.recipient, trashed.pk).node
        self.assertIsNone(restored.parent_id)

    def test_move_folder_with_the_recipients_own_trash_out_of_share(self):
        folder = FsNodeDirectoryFactory(
            name="drafts", owner=self.owner, storage=self.storage,
            parent=self.target,
        )
        trashed = FsNodeFileFactory(
            name="old.txt", owner=self.owner, storage=self.storage,
            parent=folder, size=10,
        )

        self.client.force_login(self.recipient)
        response = self.client.delete(
            reverse("fs_node_by_id", kwargs={"node_id": trashed.pk}),
        )
        self.assertEqual(response.status_code, 200, response.content)
        trashed.refresh_from_db()
        self.assertEqual(trashed.trashed_by_id, self.recipient.pk)

        # The mover trashed it, but the entry stays with the tree owner.
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": folder.pk}),
            data={"parent_id": None},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        folder.refresh_from_db()
        trashed.refresh_from_db()
        self.assertEqual(folder.owner_id, self.recipient.pk)
        self.assertIsNone(folder.parent_id)
        self.assertEqual(trashed.owner_id, self.owner.pk)
        self.assertEqual(trashed.trashed_by_id, self.recipient.pk)
        self.assertIsNone(trashed.parent_id)
        # The owner sees the entry, and so does the user who trashed it.
        self.assertIn(
            trashed.pk,
            [entry.pk for entry in trash_service.get_trash_roots(self.owner)],
        )
        self.assertIn(
            trashed.pk,
            [entry.pk for entry in trash_service.get_trash_roots(self.recipient)],
        )
        restored = trash_service.restore_fs_node(self.recipient, trashed.pk).node
        self.assertIsNone(restored.parent_id)

    def test_move_folder_with_the_tree_owners_trash_out_of_share(self):
        folder = FsNodeDirectoryFactory(
            name="drafts", owner=self.owner, storage=self.storage,
            parent=self.target,
        )
        trashed = FsNodeFileFactory(
            name="old.txt", owner=self.owner, storage=self.storage,
            parent=folder, size=10,
        )
        # The tree owner trashed it, so it stays in their tree.
        trash_service.trash_fs_node(self.owner, trashed.pk)

        self.client.force_login(self.recipient)
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": folder.pk}),
            data={"parent_id": None},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        folder.refresh_from_db()
        trashed.refresh_from_db()
        self.assertEqual(folder.owner_id, self.recipient.pk)
        self.assertEqual(trashed.owner_id, self.owner.pk)
        self.assertEqual(trashed.trashed_by_id, self.owner.pk)
        self.assertIsNone(trashed.parent_id)
        self.assertIn(
            trashed.pk,
            [entry.pk for entry in trash_service.get_trash_roots(self.owner)],
        )

    def test_move_folder_with_a_tombstoned_row_detaches_it(self):
        folder = FsNodeDirectoryFactory(
            name="half-gone", owner=self.recipient, storage=self.storage,
        )
        victim = FsNodeFileFactory(
            name="gone.txt", owner=self.recipient, storage=self.storage,
            parent=folder,
        )
        # A row mid-purge stays with its owner; the live folder still moves.
        FsNode.objects.filter(pk=victim.pk).update(deleted_at=timezone.now())

        self.client.force_login(self.recipient)
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": folder.pk}),
            data={"parent_id": self.alias.pk},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        folder.refresh_from_db()
        victim.refresh_from_db()
        self.assertEqual(folder.owner_id, self.owner.pk)
        self.assertEqual(folder.parent_id, self.target.pk)
        self.assertEqual(victim.owner_id, self.recipient.pk)
        self.assertIsNone(victim.parent_id)
        self.assertIsNotNone(victim.deleted_at)

    def test_trashed_cluster_leaves_with_its_children(self):
        folder = FsNodeDirectoryFactory(
            name="box", owner=self.recipient, storage=self.storage,
        )
        batch_root = FsNodeDirectoryFactory(
            name="junk", owner=self.recipient, storage=self.storage,
            parent=folder,
        )
        child = FsNodeFileFactory(
            name="deep.txt", owner=self.recipient, storage=self.storage,
            parent=batch_root, size=10,
        )
        trash_service.trash_fs_node(self.recipient, batch_root.pk)

        self.client.force_login(self.recipient)
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": folder.pk}),
            data={"parent_id": self.alias.pk},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        folder.refresh_from_db()
        batch_root.refresh_from_db()
        child.refresh_from_db()
        self.assertEqual(folder.owner_id, self.owner.pk)
        # The whole batch left together and kept its internal order.
        self.assertEqual(batch_root.owner_id, self.recipient.pk)
        self.assertIsNone(batch_root.parent_id)
        self.assertEqual(child.owner_id, self.recipient.pk)
        self.assertEqual(child.parent_id, batch_root.pk)
        self.assertEqual(batch_root.trash_batch_id, child.trash_batch_id)
        self.assertIn(
            batch_root.pk,
            [entry.pk for entry in trash_service.get_trash_roots(self.recipient)],
        )

    def test_transfer_revokes_public_share_inside_subtree(self):
        share = SharedNodeFactory(owner=self.recipient, root_fs_node=self.file)
        self.assertIsNone(share.revoked_at)

        own_file = FsNodeDirectoryFactory(
            name="inbox", owner=self.recipient, storage=self.storage,
        )
        self.file.parent = own_file
        self.file.save(update_fields=("parent",))

        self.client.force_login(self.recipient)
        response = self.client.patch(
            reverse("fs_node_by_id", kwargs={"node_id": own_file.pk}),
            data={"parent_id": self.alias.pk},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        share.refresh_from_db()
        self.assertIsNotNone(share.revoked_at)

    def test_foreign_permanent_delete_is_rejected(self):
        self.client.force_login(self.recipient)
        response = self.client.delete(
            reverse("fs_node_by_id", kwargs={"node_id": self.file.pk})
            + "?permanent=true",
        )
        self.assertEqual(response.status_code, 404)
        self.assertTrue(FsNode.active.filter(pk=self.file.pk).exists())


class AliasTrashTests(AliasTestBase):
    def test_recipient_trash_goes_to_owner_trash_with_trashed_by(self):
        self.client.force_login(self.recipient)
        response = self.client.delete(
            reverse("fs_node_by_id", kwargs={"node_id": self.file.pk}),
        )
        self.assertEqual(response.status_code, 200, response.content)
        payload = response.json()
        self.assertEqual(payload["owner"], self.owner.full_name)
        self.assertEqual(payload["trashed_by"], self.recipient.full_name)
        self.assertFalse(payload["can_purge"])
        self.assertTrue(payload["is_shared"])

        self.file.refresh_from_db()
        self.assertEqual(self.file.owner_id, self.owner.pk)
        self.assertEqual(self.file.trashed_by_id, self.recipient.pk)

        self.client.force_login(self.owner)
        owner_trash = self.client.get(reverse("trash_list")).json()["entries"]
        self.assertEqual(len(owner_trash), 1)
        self.assertTrue(owner_trash[0]["can_purge"])

        self.client.force_login(self.recipient)
        recipient_trash = self.client.get(reverse("trash_list")).json()["entries"]
        self.assertEqual(len(recipient_trash), 1)
        self.assertFalse(recipient_trash[0]["can_purge"])

    def test_recipient_cannot_purge_foreign_entry(self):
        self.client.force_login(self.recipient)
        self.client.delete(reverse("fs_node_by_id", kwargs={"node_id": self.file.pk}))
        entry_id = FsNode.trash.get(pk=self.file.pk).pk

        response = self.client.delete(reverse("trash_entry", kwargs={"entry_id": entry_id}))
        self.assertEqual(response.status_code, 404)
        self.assertTrue(FsNode.trash.filter(pk=entry_id).exists())

        self.client.force_login(self.owner)
        response = self.client.delete(reverse("trash_entry", kwargs={"entry_id": entry_id}))
        self.assertEqual(response.status_code, 202)

    def test_recipient_empty_trash_skips_foreign_entries(self):
        self.client.force_login(self.recipient)
        self.client.delete(reverse("fs_node_by_id", kwargs={"node_id": self.file.pk}))

        response = self.client.post(reverse("trash_empty"))
        self.assertEqual(response.status_code, 202, response.content)
        self.assertEqual(response.json()["job_ids"], [])
        self.assertTrue(FsNode.trash.filter(pk=self.file.pk).exists())

    def test_recipient_restores_foreign_entry(self):
        self.client.force_login(self.recipient)
        self.client.delete(reverse("fs_node_by_id", kwargs={"node_id": self.file.pk}))
        response = self.client.post(
            reverse("trash_entry_restore", kwargs={"entry_id": self.file.pk}),
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.file.refresh_from_db()
        self.assertIsNone(self.file.trashed_at)
        self.assertEqual(self.file.owner_id, self.owner.pk)

    def test_trashing_alias_leaves_share(self):
        alias_id = self.alias.pk
        self.client.force_login(self.recipient)
        response = self.client.delete(
            reverse("fs_node_by_id", kwargs={"node_id": alias_id}),
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertFalse(FsNode.objects.filter(pk=alias_id).exists())
        grant = NodeAccessGrant.objects.get(link_node__isnull=True, node=self.target)
        self.assertEqual(grant.state, NodeAccessGrant.State.LEFT)

    def test_trashing_target_removes_alias_and_restore_recreates_it(self):
        self.client.force_login(self.owner)
        response = self.client.delete(
            reverse("fs_node_by_id", kwargs={"node_id": self.target.pk}),
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertFalse(FsNode.objects.filter(pk=self.alias.pk).exists())
        grant = NodeAccessGrant.objects.get(node=self.target)
        self.assertEqual(grant.state, NodeAccessGrant.State.ACCEPTED)
        self.assertIsNone(grant.link_node)

        # The target is unavailable while trashed.
        self.client.force_login(self.recipient)
        self.assertEqual(self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.target.pk}),
        ).status_code, 404)

        self.client.force_login(self.owner)
        response = self.client.post(
            reverse("trash_entry_restore", kwargs={"entry_id": self.target.pk}),
        )
        self.assertEqual(response.status_code, 200, response.content)

        grant.refresh_from_db()
        self.assertIsNotNone(grant.link_node)
        self.assertEqual(
            FsNode.objects.get(pk=grant.link_node_id).name,
            "shared-root",
        )
        self.client.force_login(self.recipient)
        self.assertEqual(self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": grant.link_node_id}),
        ).status_code, 200)

    def test_permanent_delete_of_folder_with_alias_marks_left(self):
        folder = FsNodeDirectoryFactory(
            name="keep", owner=self.recipient, storage=self.storage,
        )
        self.alias.parent = folder
        self.alias.save(update_fields=("parent",))

        self.client.force_login(self.recipient)
        response = self.client.delete(
            reverse("fs_node_by_id", kwargs={"node_id": folder.pk}) + "?permanent=true",
        )
        self.assertEqual(response.status_code, 202, response.content)
        self.assertFalse(FsNode.objects.filter(pk=self.alias.pk).exists())
        grant = NodeAccessGrant.objects.get(node=self.target)
        self.assertEqual(grant.state, NodeAccessGrant.State.LEFT)


class AliasGrantAndQuotaTests(AliasTestBase):
    def test_grant_on_symlink_is_rejected(self):
        self.client.force_login(self.recipient)
        other = UserFactory(storage=self.storage)
        response = self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": self.alias.pk}),
            data={"user_id": other.pk, "role": "viewer"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("links", response.json()["detail"])

    def test_alias_not_counted_in_node_quota(self):
        FsNodeDirectoryFactory(owner=self.recipient, storage=self.storage)
        used_bytes, used_nodes = calculate_usage(self.recipient.pk)
        # Two aliases + one plain directory: only the plain one counts.
        self.assertEqual((used_bytes, used_nodes), (0, 1))


class AliasArchiveTests(AliasTestBase):
    def test_alias_directory_download_archives_target(self):
        self.client.force_login(self.recipient)
        response = self.client.get(
            reverse("download_file", kwargs={"pk": self.alias.pk}) + "?format=json",
        )
        self.assertEqual(response.status_code, 202, response.content)
        job_id = response.json()["job_id"]
        job = _get_archive_job(job_id)
        self.assertEqual(job.requested_by_id, self.recipient.pk)
        self.assertEqual(job.root_node_uuid, self.target.pk)
        self.assertEqual(job.total_files, 1)


def _get_archive_job(job_id):
    from polyfile.apps.storage.models import FsNodeArchiveJob

    return FsNodeArchiveJob.objects.get(pk=job_id)
