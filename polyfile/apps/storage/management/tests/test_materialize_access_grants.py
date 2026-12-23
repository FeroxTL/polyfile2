import io

from django.core.management import call_command
from django.test import TestCase

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage.factories import (
    TEST_STORAGE_KEY,
    FsNodeDirectoryFactory,
)
from polyfile.apps.storage.models import FsNode, NodeAccessGrant


class MaterializeAccessGrantsCommandTests(TestCase):
    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.owner = UserFactory()
        self.recipient = UserFactory()
        self.target = FsNodeDirectoryFactory(
            name="shared-root", owner=self.owner,
        )

    def _grant(
        self, *, state: NodeAccessGrant.State, with_alias: bool = False,
        link_target: FsNode | None = None,
    ) -> NodeAccessGrant:
        grant = NodeAccessGrant.objects.create(
            node=link_target or self.target,
            user=self.recipient,
            created_by=self.owner,
            state=state,
        )
        if with_alias:
            alias = FsNode.objects.create(
                type=FsNode.TypeChoices.SYMLINK,
                name="shared-root",
                link_target=link_target or self.target,
                owner=self.recipient,
                mime_type=FsNode.SYMLINK_MIME_TYPE,
            )
            grant.link_node = alias
            grant.save(update_fields=("link_node",))
        return grant

    def test_creates_alias_for_accepted_grant(self) -> None:
        grant = self._grant(state=NodeAccessGrant.State.ACCEPTED)
        stdout = io.StringIO()

        call_command("materialize_access_grants", stdout=stdout, stderr=stdout)

        grant.refresh_from_db()
        self.assertIsNotNone(grant.link_node_id)
        alias = FsNode.objects.get(pk=grant.link_node_id)
        self.assertEqual(alias.type, FsNode.TypeChoices.SYMLINK)
        self.assertEqual(alias.owner_id, self.recipient.pk)
        self.assertEqual(alias.mime_type, FsNode.SYMLINK_MIME_TYPE)
        self.assertIn("Done: 1 alias(es) created", stdout.getvalue())

    def test_is_idempotent(self) -> None:
        grant = self._grant(state=NodeAccessGrant.State.ACCEPTED, with_alias=True)
        alias_id = grant.link_node_id
        stdout = io.StringIO()

        call_command("materialize_access_grants", stdout=stdout, stderr=stdout)

        grant.refresh_from_db()
        self.assertEqual(grant.link_node_id, alias_id)
        self.assertEqual(
            FsNode.objects.filter(type=FsNode.TypeChoices.SYMLINK).count(),
            1,
        )
        self.assertIn("Done: 0 alias(es) created", stdout.getvalue())

    def test_skips_pending_and_unavailable_targets(self) -> None:
        pending = self._grant(state=NodeAccessGrant.State.PENDING)
        trashed_target = FsNodeDirectoryFactory(
            name="gone", owner=self.owner,
            trashed_at="2026-01-01T00:00:00Z",
        )
        unavailable = self._grant(
            state=NodeAccessGrant.State.ACCEPTED,
            link_target=trashed_target,
        )
        stdout = io.StringIO()

        call_command("materialize_access_grants", stdout=stdout, stderr=stdout)

        pending.refresh_from_db()
        unavailable.refresh_from_db()
        self.assertIsNone(pending.link_node_id)
        self.assertIsNone(unavailable.link_node_id)
        self.assertIn("Done: 0 alias(es) created", stdout.getvalue())
