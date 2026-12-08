from django.test import TestCase

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    StorageFactory,
)
from polyfile.apps.storage.models import FsNode, NodeAccessGrant


class SymlinkModelTests(TestCase):
    """Model-level contract for directory symlink nodes (navigation only)."""

    def setUp(self):
        self.storage = StorageFactory()
        self.owner = UserFactory(storage=self.storage)
        self.recipient = UserFactory(storage=self.storage)
        self.target = FsNodeDirectoryFactory(
            name="shared-root", owner=self.owner, storage=self.storage,
        )

    def _make_alias(self) -> FsNode:
        return FsNodeDirectoryFactory(
            name="S",
            type=FsNode.TypeChoices.SYMLINK,
            link_target=self.target,
            mime_type=FsNode.SYMLINK_MIME_TYPE,
            owner=self.recipient,
            storage=self.storage,
        )

    def test_symlink_is_directory_but_not_file(self):
        alias = self._make_alias()
        self.assertTrue(alias.is_directory)
        self.assertTrue(alias.is_symlink)
        self.assertFalse(alias.is_file)
        self.assertEqual(alias.mime_type, FsNode.SYMLINK_MIME_TYPE)

    def test_deleting_target_clears_link_target(self):
        alias = self._make_alias()
        self.target.delete()
        alias.refresh_from_db()
        self.assertIsNone(alias.link_target)

    def test_deleting_alias_clears_grant_link_node(self):
        alias = self._make_alias()
        grant = NodeAccessGrant.objects.create(
            node=self.target,
            user=self.recipient,
            created_by=self.owner,
            link_node=alias,
        )
        alias.delete()
        grant.refresh_from_db()
        self.assertIsNone(grant.link_node)
