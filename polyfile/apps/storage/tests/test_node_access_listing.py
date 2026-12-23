"""Batch access resolution for listings must stay equivalent to the
single-node resolver, and must not scale with the page size.

``utils.get_fs_node_with_children()`` resolves a whole page of children at
once; every row used to cost its own ancestor walk plus a grant query. These
tests pin down three things: the batched answer equals what
``get_node_access()`` returns for the same row, an inherited grant reaches
every descendant on one page without extra queries, and aliases resolve through
their target exactly like a single alias listing does.
``EntryPointParityTests`` additionally pins the two listing entry points (path
and UUID) to one semantic: they share the alias helper in ``utils``, so their
results must stay identical for the same node.
"""

from pathlib import PurePosixPath

from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils.timezone import now

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.accounts.models import User
from polyfile.apps.storage.factories import (
    TEST_STORAGE_KEY,
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
)
from polyfile.apps.storage.models import (
    FsNode,
    NodeAccessGrant,
)
from polyfile.apps.storage.node_access import (
    get_many_node_access,
    get_node_access,
)
from polyfile.apps.storage.resolver import is_symlink_target_valid
from polyfile.apps.storage.utils import (
    FsNodeWithChildren,
    get_fs_node_with_children,
    get_fs_node_with_children_by_id,
)

EDITOR = NodeAccessGrant.Role.EDITOR.value
VIEWER = NodeAccessGrant.Role.VIEWER.value


class _Tree(TestCase):
    """A small tree: ``root/folder-a``, ``root/folder-b/file-b``."""

    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.owner = UserFactory()
        self.alice = UserFactory()
        self.bob = UserFactory()

        self.root = FsNodeDirectoryFactory(
            name="root", owner=self.owner,
        )
        self.folder_a = FsNodeDirectoryFactory(
            name="folder-a", parent=self.root, owner=self.owner,
        )
        self.folder_b = FsNodeDirectoryFactory(
            name="folder-b", parent=self.root, owner=self.owner,
        )
        self.file_b = FsNodeFileFactory(
            name="file-b.txt", parent=self.folder_b, owner=self.owner,
        )

    def _dir(self, name: str, owner: User | None = None) -> FsNode:
        return FsNodeDirectoryFactory(
            name=name, owner=owner or self.owner,
            parent=self.root,
        )

    def grant(self, node: FsNode, user: User, role: str = VIEWER) -> NodeAccessGrant:
        """Create an already accepted share of ``node`` with ``user``."""
        return NodeAccessGrant.objects.create(
            node=node, user=user, role=role, created_by=self.owner,
            state=NodeAccessGrant.State.ACCEPTED.value,
        )

    def alias(self, target: FsNode, owner: User) -> FsNode:
        """Insert a symlink row the way ``materialize_grant_alias()`` does."""
        return FsNode.objects.create(
            type=FsNode.TypeChoices.SYMLINK, name=f"alias-{owner.username}",
            link_target=target, owner=owner, storage_key=self.storage,
            mime_type=FsNode.SYMLINK_MIME_TYPE, parent=self.root,
        )

    def list_children(self, user: User, node: FsNode) -> list:
        """One page of children for ``node`` seen by ``user``."""
        result = get_fs_node_with_children(
            user=user, path=PurePosixPath(f"/{node.name}/"), limit=10,
        )
        self.assertEqual(result.current.pk, node.pk)
        return list(result.children)

    def list_by_id(self, user: User, node: FsNode) -> list:
        """One page of children for ``node`` by UUID.

        Only this entry point reaches a foreign tree without walking the
        owner's paths: Bob navigates his own alias, not the owner's root.
        """
        result = get_fs_node_with_children_by_id(user=user, node_id=node.pk)
        self.assertEqual(result.current.pk, node.pk)
        return list(result.children)


class BatchResolutionTests(_Tree):
    """The batch helper must agree with the single-node resolver."""

    def test_matches_per_node_resolution(self) -> None:
        self.grant(self.root, self.alice)
        self.grant(self.folder_b, self.bob, EDITOR)

        for actor, directory, rows in (
            (self.alice, self.root, [self.folder_a, self.folder_b]),
            (self.bob, self.folder_b, [self.file_b]),
        ):
            resolved = get_many_node_access(actor, rows)
            self.assertEqual(
                set(resolved), {row.pk for row in rows},
                f"{actor.username}: rows missing from the batch mapping",
            )
            for row in rows:
                payload = resolved[row.pk].as_payload()
                reference = get_node_access(actor, row.pk).as_payload()
                self.assertEqual(payload["role"], reference["role"])
                self.assertEqual(payload["can_write"], reference["can_write"])
                # Batched resolution must agree with the single-row resolver on
                # the access root (internal property, not part of the payload).
                self.assertEqual(
                    resolved[row.pk].access_root_id,
                    get_node_access(actor, row.pk).root_id,
                )

    def test_inherited_grant_reaches_nested_rows(self) -> None:
        """A grant on an ancestor applies to every descendant, not just the
        granted node itself - that is what listing a shared folder has to do.
        """
        self.grant(self.root, self.alice)

        rows = get_many_node_access(self.alice, [self.folder_a, self.file_b])

        for row in (self.folder_a, self.file_b):
            payload = rows[row.pk].as_payload()
            reference = get_node_access(self.alice, row.pk).as_payload()
            self.assertEqual(payload["role"], reference["role"])
            self.assertFalse(payload["can_write"])

    def test_page_cost_does_not_grow_with_row_count(self) -> None:
        """A page of foreign children costs the same queries regardless of
        how many rows it holds - otherwise listing a big folder is O(n).
        """
        self.grant(self.root, self.alice)
        small_page = [self._dir(f"small-{i}") for i in range(5)]
        large_page = [self._dir(f"large-{i}") for i in range(40)]

        with CaptureQueriesContext(connection) as ctx:
            get_many_node_access(self.alice, small_page)
        small_queries = len(ctx.captured_queries)

        with CaptureQueriesContext(connection) as ctx:
            get_many_node_access(self.alice, large_page)

        self.assertEqual(len(ctx.captured_queries), small_queries)
        self.assertLessEqual(small_queries, 3, "chains and grants are queried twice")

    def test_own_tree_costs_no_queries(self) -> None:
        """An owned page is decided without touching the database at all."""
        rows = [self._dir(f"own-{i}") for i in range(20)]
        with CaptureQueriesContext(connection) as ctx:
            get_many_node_access(self.owner, rows)

        self.assertEqual(len(ctx.captured_queries), 0)
        resolved = get_many_node_access(self.owner, rows)
        self.assertEqual(set(resolved), {row.pk for row in rows})
        for row in rows:
            self.assertTrue(resolved[row.pk].as_payload()["can_write"])

    def test_foreign_row_without_grants_stays_read_only(self) -> None:
        """Rows the resolver cannot reach get a read-only payload, never an
        escalated owner view and never a missing ``access`` key."""
        rows = get_many_node_access(self.bob, [self.folder_a])

        payload = rows[self.folder_a.pk].as_payload()
        # Read-only means no write access; ``can_write`` is the only flag that
        # expresses it now (per-action capability flags were removed).
        self.assertEqual(payload["role"], VIEWER)
        self.assertFalse(payload["can_write"])



class SymlinkResolutionTests(_Tree):
    """Alias rows resolve against their target's chain."""

    def test_alias_uses_the_target_grant(self) -> None:
        self.grant(self.folder_b, self.bob, EDITOR)
        alias = self.alias(self.folder_b, self.bob)

        resolved = get_many_node_access(self.bob, [alias])

        payload = resolved[alias.pk].as_payload()
        reference = get_node_access(self.bob, self.folder_b.pk).as_payload()
        self.assertEqual(payload["role"], reference["role"])
        self.assertTrue(payload["can_write"])
        self.assertTrue(payload["is_link"])

    def test_broken_alias_is_read_only_and_never_escalates(self) -> None:
        """An alias with no usable target stays read-only.

        The alias row belongs to the recipient, so falling back to the owner
        branch would hand out rename/move/trash on a link the grant never
        gave - exactly the escalation this must prevent.
        """
        alias = self.alias(self.folder_b, self.bob)
        FsNode.objects.filter(pk=alias.pk).update(link_target=None)

        resolved = get_many_node_access(self.bob, [alias])
        payload = resolved[alias.pk].as_payload()

        self.assertFalse(payload["can_write"])
        self.assertTrue(payload["is_shared"])
        self.assertTrue(payload["is_link"])


class SharedListingTests(_Tree):
    """End-to-end through the listing helper Bob actually uses."""

    def test_shared_folder_lists_with_view_access(self) -> None:
        """Bob opens his alias into a view-only share: every row carries
        a payload derived from his grant - not the owner's permissions.
        """
        self.grant(self.root, self.bob)
        alias = self.alias(self.root, self.bob)

        children = self.list_by_id(self.bob, alias)

        self.assertTrue(children)
        payloads = [child._fs_node_access.as_payload() for child in children]
        self.assertEqual({item["role"] for item in payloads}, {VIEWER})
        self.assertFalse(any(item["can_write"] for item in payloads))

    def test_editor_grant_gives_write_on_shared_children(self) -> None:
        self.grant(self.root, self.bob, EDITOR)
        alias = self.alias(self.root, self.bob)

        children = self.list_by_id(self.bob, alias)

        payloads = [child._fs_node_access.as_payload() for child in children]
        self.assertTrue(all(item["can_write"] for item in payloads))


class EntryPointParityTests(_Tree):
    """The path and UUID listing entry points must agree on the same node."""

    @staticmethod
    def _snapshot(result: FsNodeWithChildren) -> tuple:
        """Comparable view of one listing result across both entry points."""
        return (
            result.current.pk if result.current is not None else None,
            sorted(child.pk for child in result.children),
            [ancestor.pk for ancestor in result.ancestors],
            result.next_cursor,
            result.access.as_payload() if result.access is not None else None,
        )

    def _make_bob_tree(self) -> tuple[FsNode, FsNode]:
        """(bob's root, a broken symlink in it)."""
        bob_root = FsNodeDirectoryFactory(name="bob-root", owner=self.bob)
        alias = FsNode.objects.create(
            type=FsNode.TypeChoices.SYMLINK, name="alias-broken",
            link_target=None, owner=self.bob, storage_key=self.storage,
            mime_type=FsNode.SYMLINK_MIME_TYPE, parent=bob_root,
        )
        return bob_root, alias

    def test_directory_path_and_uuid_agree(self) -> None:
        by_path = get_fs_node_with_children(
            user=self.owner, path=PurePosixPath("/root/folder-a"),
        )
        by_id = get_fs_node_with_children_by_id(
            user=self.owner, node_id=self.folder_a.pk,
        )
        self.assertEqual(self._snapshot(by_path), self._snapshot(by_id))

    def test_valid_alias_path_and_uuid_agree(self) -> None:
        """Bob's alias into a shared folder: the path walk and the UUID lookup
        must resolve to exactly one listing (both go through ``_alias_listing``)."""
        self.grant(self.folder_b, self.bob, EDITOR)
        bob_root = FsNodeDirectoryFactory(name="bob-root", owner=self.bob)
        alias = FsNode.objects.create(
            type=FsNode.TypeChoices.SYMLINK, name="link-to-folder-b",
            link_target=self.folder_b, owner=self.bob,
            storage_key=self.storage,
            mime_type=FsNode.SYMLINK_MIME_TYPE, parent=bob_root,
        )

        by_path = get_fs_node_with_children(
            user=self.bob, path=PurePosixPath("/bob-root/link-to-folder-b"),
        )
        by_id = get_fs_node_with_children_by_id(user=self.bob, node_id=alias.pk)

        self.assertEqual(self._snapshot(by_path), self._snapshot(by_id))
        # The shared folder is visible through the grant, not empty.
        self.assertEqual(
            sorted(child.pk for child in by_path.children), [self.file_b.pk],
        )
        self.assertEqual(by_path.access.role, EDITOR)

    def test_broken_alias_path_and_uuid_agree(self) -> None:
        _bob_root, alias = self._make_bob_tree()

        by_path = get_fs_node_with_children(
            user=self.bob, path=PurePosixPath("/bob-root/alias-broken"),
        )
        by_id = get_fs_node_with_children_by_id(user=self.bob, node_id=alias.pk)

        self.assertEqual(self._snapshot(by_path), self._snapshot(by_id))
        self.assertIsNone(by_path.access)
        self.assertIsNone(by_id.access)
        self.assertEqual(list(by_path.children), [])

    def test_trashed_target_treats_alias_as_broken(self) -> None:
        """A target that entered the trash invalidates its alias in both entry
        points - the single source of truth is ``resolver.is_symlink_target_valid``.
        """
        self.grant(self.folder_b, self.bob, EDITOR)
        bob_root = FsNodeDirectoryFactory(name="bob-root", owner=self.bob)
        alias = FsNode.objects.create(
            type=FsNode.TypeChoices.SYMLINK, name="link-to-folder-b",
            link_target=self.folder_b, owner=self.bob,
            storage_key=self.storage,
            mime_type=FsNode.SYMLINK_MIME_TYPE, parent=bob_root,
        )
        FsNode.objects.filter(pk=self.folder_b.pk).update(trashed_at=now())

        for result in (
            get_fs_node_with_children(
                user=self.bob, path=PurePosixPath("/bob-root/link-to-folder-b"),
            ),
            get_fs_node_with_children_by_id(user=self.bob, node_id=alias.pk),
        ):
            self.assertIsNone(result.access)
            self.assertEqual(list(result.children), [])


class SymlinkTargetValidityTests(TestCase):
    """``resolver.is_symlink_target_valid`` must reject every invalidating shape."""

    @staticmethod
    def _directory(**kwargs) -> FsNode:
        return FsNode(name="target", type=FsNode.TypeChoices.DIRECTORY, **kwargs)

    def test_only_usable_directories_are_valid(self) -> None:
        self.assertTrue(is_symlink_target_valid(self._directory()))
        self.assertFalse(is_symlink_target_valid(None))
        # A file or a nested symlink can never serve as a listing target.
        self.assertFalse(is_symlink_target_valid(
            FsNode(name="f.txt", type=FsNode.TypeChoices.FILE),
        ))
        self.assertFalse(is_symlink_target_valid(
            FsNode(name="inner", type=FsNode.TypeChoices.SYMLINK),
        ))

    def test_each_invalidation_field_is_respected(self) -> None:
        for field in ("deleted_at", "trashed_at", "trash_retained_at"):
            with self.subTest(field=field):
                target = self._directory(**{field: now()})
                self.assertFalse(is_symlink_target_valid(target))


