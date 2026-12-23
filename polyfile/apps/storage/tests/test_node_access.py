import uuid
from datetime import timedelta
from unittest import mock

from django.http import HttpResponse
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils import timezone

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.accounts.models import User, UserBlock
from polyfile.apps.storage import trash_service
from polyfile.apps.storage.factories import (
    TEST_STORAGE_KEY,
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
)
from polyfile.apps.storage.models import FsNode, NodeAccessGrant
from polyfile.apps.storage.node_access import (
    accept_grant,
    get_node_access,
    is_read_access,
    leave_grant,
    revoke_grant,
)


class NodeAccessGrantsApiTests(TestCase):
    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.owner = UserFactory()
        self.recipient = UserFactory()
        self.root = FsNodeDirectoryFactory(
            name="shared-root",
            owner=self.owner,
        )
        self.subdir = FsNodeDirectoryFactory(
            name="nested",
            owner=self.owner,
            parent=self.root,
        )

    def _create_grant(
        self, *, user_id: int | None = None, role: str = "viewer", accept: bool = True,
    ) -> tuple[HttpResponse, dict]:
        url = reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk})
        payload = {
            key: value
            for key, value in {
                "user_id": user_id,
                "role": role,
            }.items()
            if value is not None
        }
        response = self.client.post(url, data=payload, content_type="application/json")
        if accept and response.status_code == 201 and user_id is not None:
            grant_id = response.json()["id"]
            self.client.force_login(User.objects.get(pk=user_id))
            self.client.post(
                reverse(
                    "node_access_grant_action",
                    kwargs={"grant_id": grant_id, "action": "accept"},
                ),
            )
            self.client.force_login(self.owner)
        return response, payload

    def test_owner_lists_and_creates_grants(self) -> None:
        self.client.force_login(self.owner)
        response, _ = self._create_grant(user_id=self.recipient.pk)
        self.assertEqual(response.status_code, 201, response.content)

        detail = reverse(
            "node_access_grants_by_node",
            kwargs={"node_id": self.root.pk},
        )
        list_response = self.client.get(detail)
        self.assertEqual(list_response.status_code, 200)
        self.assertEqual(len(list_response.json()["items"]), 1)
        grant = NodeAccessGrant.objects.get()
        self.assertEqual(grant.role, NodeAccessGrant.Role.VIEWER)
        self.assertIsNone(grant.revoked_at)

    def test_owner_can_patch_grant(self) -> None:
        self.client.force_login(self.owner)
        response, _ = self._create_grant(user_id=self.recipient.pk)
        grant_id = response.json()["id"] if response.json().get("id") is not None else NodeAccessGrant.objects.get().pk
        url = f"/api/v1/fs-node/{self.root.pk}/access-grants/{grant_id}/"
        patch_response = self.client.patch(
            url,
            data={"role": NodeAccessGrant.Role.EDITOR.value},
            content_type="application/json",
        )
        self.assertEqual(patch_response.status_code, 200, patch_response.content)
        self.assertEqual(NodeAccessGrant.objects.get().role, NodeAccessGrant.Role.EDITOR)

    def test_recipient_cannot_manage_grant_api(self) -> None:
        self.client.force_login(self.owner)
        response, _ = self._create_grant(user_id=self.recipient.pk)
        grant_id = (
            response.json().get("id")
            if response.json().get("id") is not None
            else NodeAccessGrant.objects.get().pk
        )
        url = f"/api/v1/fs-node/{self.root.pk}/access-grants/{grant_id}/"
        self.client.force_login(self.recipient)
        self.assertEqual(
            self.client.patch(url, data={"role": NodeAccessGrant.Role.EDITOR.value}).status_code,
            404,
        )
        self.assertEqual(self.client.delete(url).status_code, 404)

    def test_group_id_is_rejected(self) -> None:
        self.client.force_login(self.owner)
        url = reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk})
        response = self.client.post(
            url,
            data={"group_id": 1, "role": "viewer"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400, response.content)
        self.assertFalse(NodeAccessGrant.objects.exists())

    def test_recipient_has_inherited_read_access(self) -> None:
        self.client.force_login(self.owner)
        response, _ = self._create_grant(user_id=self.recipient.pk)
        self.assertEqual(response.status_code, 201, response.content)

        self.client.force_login(self.recipient)
        root_response = self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.root.pk}),
        )
        self.assertEqual(root_response.status_code, 200)
        root_payload = root_response.json()
        self.assertEqual(root_payload["current"]["access"]["role"], NodeAccessGrant.Role.VIEWER)
        self.assertEqual(root_payload["current"]["access"]["is_shared"], True)
        self.assertEqual(root_payload["current"]["parent_id"], None)

        child_response = self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.subdir.pk}),
        )
        self.assertEqual(child_response.status_code, 200)
        self.assertEqual(child_response.json()["ancestors"], [{"id": str(self.root.pk), "name": "shared-root"}])
        self.assertTrue(is_read_access(self.recipient, self.subdir))

    def test_foreign_node_is_not_found(self) -> None:
        self.client.force_login(self.recipient)
        response = self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.root.pk}),
        )
        self.assertEqual(response.status_code, 404)

    def test_expires_at_is_no_longer_accepted(self) -> None:
        self.client.force_login(self.owner)
        url = reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk})
        response = self.client.post(
            url,
            data={"user_id": self.recipient.pk, "expires_at": "2030-01-01T00:00:00"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400, response.content)
        self.assertFalse(NodeAccessGrant.objects.exists())

    def test_owner_can_share_by_username(self) -> None:
        self.client.force_login(self.owner)
        url = reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk})
        response = self.client.post(
            url,
            data={"username": self.recipient.username, "role": "viewer"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(NodeAccessGrant.objects.get().user, self.recipient)

    def test_unknown_username_is_rejected(self) -> None:
        self.client.force_login(self.owner)
        url = reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk})
        response = self.client.post(
            url,
            data={"username": "missing-user", "role": "viewer"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400, response.content)
        self.assertFalse(NodeAccessGrant.objects.exists())

    def test_outgoing_grants_include_node_and_owner(self) -> None:
        self.client.force_login(self.owner)
        self._create_grant(user_id=self.recipient.pk)
        response = self.client.get(reverse("node_access_grants_outgoing"))
        self.assertEqual(response.status_code, 200)
        items = response.json()["items"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["node_name"], "shared-root")
        self.assertEqual(items[0]["owner"], self.owner.full_name)
        self.assertEqual(items[0]["recipient_user"], self.recipient.full_name)

    def test_incoming_grants_include_node_and_owner(self) -> None:
        self.client.force_login(self.owner)
        self._create_grant(user_id=self.recipient.pk)
        self.client.force_login(self.recipient)
        response = self.client.get(reverse("node_access_grants_incoming"))
        self.assertEqual(response.status_code, 200)
        items = response.json()["items"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["node_name"], "shared-root")
        self.assertEqual(items[0]["owner"], self.owner.full_name)


    def test_revoke_all_tears_down_everyone(self) -> None:
        self.client.force_login(self.owner)
        editor_response, _ = self._create_grant(user_id=self.recipient.pk, role="editor")
        self.assertEqual(editor_response.status_code, 201, editor_response.content)
        alias = NodeAccessGrant.objects.get(node=self.root).link_node
        self.assertIsNotNone(alias)

        other_recipient = UserFactory()
        other_response, _ = self._create_grant(
            user_id=other_recipient.pk, role="viewer", accept=False,
        )
        self.assertEqual(other_response.status_code, 201, other_response.content)
        third_user = UserFactory()
        declined_response, _ = self._create_grant(
            user_id=third_user.pk, role="viewer", accept=False,
        )
        self.client.force_login(third_user)
        decline = self.client.post(reverse(
            "node_access_grant_action",
            kwargs={"grant_id": declined_response.json()["id"], "action": "decline"},
        ))
        self.assertEqual(decline.status_code, 200, decline.content)
        self.client.force_login(self.owner)

        response = self.client.delete(
            reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk}),
        )

        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["removed"], 2)
        # The accepted grant is revoked: no access and no alias row.
        self.assertFalse(FsNode.objects.filter(pk=alias.pk).exists())
        self.assertFalse(NodeAccessGrant.active.filter(node=self.root).exists())
        # The pending offer was cancelled; the declined record stays for history.
        self.assertFalse(NodeAccessGrant.objects.filter(user=other_recipient).exists())
        self.assertTrue(NodeAccessGrant.objects.filter(state=NodeAccessGrant.State.DECLINED).exists())
        self.assertFalse(FsNode.active.filter(pk=self.root.pk, type=FsNode.TypeChoices.SYMLINK).exists())

    def test_revoke_all_on_foreign_node_removes_nothing(self) -> None:
        self.client.force_login(self.recipient)
        response = self.client.delete(
            reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk}),
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["removed"], 0)

    def test_node_grants_listing_shows_only_active(self) -> None:
        self.client.force_login(self.owner)
        self._create_grant(user_id=self.recipient.pk)  # accepted
        pending_user = UserFactory()
        self._create_grant(user_id=pending_user.pk, accept=False)  # pending

        revoked_user = UserFactory()
        revoked_response, _ = self._create_grant(user_id=revoked_user.pk)
        self.client.delete(
            f"/api/v1/fs-node/{self.root.pk}/access-grants/{revoked_response.json()['id']}/",
        )

        left_user = UserFactory()
        left_response, _ = self._create_grant(user_id=left_user.pk)
        self.client.force_login(left_user)
        self.client.post(reverse(
            "node_access_grant_action",
            kwargs={"grant_id": left_response.json()["id"], "action": "leave"},
        ))

        self.client.force_login(self.owner)
        declined_user = UserFactory()
        declined_response, _ = self._create_grant(
            user_id=declined_user.pk, accept=False,
        )
        self.assertEqual(declined_response.status_code, 201, declined_response.content)
        self.client.force_login(declined_user)
        self.client.post(reverse(
            "node_access_grant_action",
            kwargs={"grant_id": declined_response.json()["id"], "action": "decline"},
        ))

        self.client.force_login(self.owner)
        response = self.client.get(
            reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk}),
        )
        self.assertEqual(response.status_code, 200, response.content)
        items = response.json()["items"]
        self.assertEqual(
            sorted(item["recipient_user"] for item in items),
            sorted([self.recipient.full_name, pending_user.full_name]),
        )

    @override_settings(POLYFILE_SHARING_OFFER_TTL_DAYS=0)
    def test_expired_offer_hidden_from_node_grants_listing(self) -> None:
        self.client.force_login(self.owner)
        response, _ = self._create_grant(user_id=self.recipient.pk, accept=False)
        self.assertEqual(response.status_code, 201, response.content)

        listing = self.client.get(
            reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk}),
        )
        self.assertEqual(listing.json()["items"], [])


class NodeAccessUnitTests(TestCase):
    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.owner = UserFactory()
        self.other = UserFactory()
        self.root = FsNodeDirectoryFactory(name="root", owner=self.owner)
        self.child = FsNodeDirectoryFactory(
            name="child", owner=self.owner, parent=self.root,
        )

    def test_owner_access(self) -> None:
        access = get_node_access(self.owner, self.root.pk)
        self.assertEqual(access.role, "owner")

    def test_topmost_root_boundary(self) -> None:
        grant = NodeAccessGrant.objects.create(
            node=self.child,
            user=self.other,
            created_by=self.owner,
            role=NodeAccessGrant.Role.EDITOR,
            state=NodeAccessGrant.State.ACCEPTED,
        )
        access = get_node_access(self.other, self.child.pk)
        self.assertEqual(access.role, NodeAccessGrant.Role.EDITOR)
        self.assertEqual(access.root_id, self.child.pk)
        self.assertEqual(access.ancestors, ())
        self.assertEqual(grant.is_active, True)


class NodeAccessConsentApiTests(TestCase):
    """Consent flow: pending offers, accept/decline/leave, revoke and offer TTL."""

    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.owner = UserFactory()
        self.recipient = UserFactory()
        self.root = FsNodeDirectoryFactory(
            name="shared-root", owner=self.owner,
        )

    def _offer(self, *, accept: bool = False) -> str:
        self.client.force_login(self.owner)
        response = self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk}),
            data={"user_id": self.recipient.pk, "role": "viewer"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        grant_id = response.json()["id"]
        if accept:
            self._act(grant_id, "accept")
        return grant_id

    def _act(self, grant_id: str, action: str) -> HttpResponse:
        self.client.force_login(self.recipient)
        return self.client.post(reverse(
            "node_access_grant_action",
            kwargs={"grant_id": grant_id, "action": action},
        ))

    def _incoming(self, **params) -> HttpResponse:
        self.client.force_login(self.recipient)
        return self.client.get(reverse("node_access_grants"), params)

    def _outgoing(self, **params) -> HttpResponse:
        self.client.force_login(self.owner)
        return self.client.get(reverse("node_access_grants"), params)

    def _node_response(self) -> HttpResponse:
        self.client.force_login(self.recipient)
        return self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.root.pk}),
        )

    def test_pending_offer_does_not_grant_access(self) -> None:
        grant_id = self._offer()
        self.assertEqual(NodeAccessGrant.objects.get(pk=grant_id).state, "pending")

        self.assertEqual(self._node_response().status_code, 404)
        pending = self._incoming(direction="incoming", status="pending")
        items = pending.json()["items"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["status"], "pending")

    def test_accept_gives_access_and_updates_state(self) -> None:
        grant_id = self._offer()
        response = self._act(grant_id, "accept")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["state"], "accepted")
        self.assertTrue(NodeAccessGrant.objects.get(pk=grant_id).is_active)
        self.assertEqual(self._node_response().status_code, 200)

    def test_accept_rolls_back_when_alias_creation_fails(self) -> None:
        """A failed alias creation must not leave an accepted offer without its alias."""

        grant_id = self._offer()

        with mock.patch(
            "polyfile.apps.storage.node_access.materialize_grant_alias",
            side_effect=RuntimeError("alias creation failed"),
        ), self.assertRaises(RuntimeError):
            accept_grant(self.recipient, grant_id)

        grant = NodeAccessGrant.objects.get(pk=grant_id)
        self.assertEqual(grant.state, NodeAccessGrant.State.PENDING)
        self.assertIsNone(grant.link_node_id)

    def test_revoke_rolls_back_when_alias_deletion_fails(self) -> None:
        """A failed alias deletion must not leave the offer revoked with its alias around."""

        grant_id = self._offer(accept=True)
        alias_id = NodeAccessGrant.objects.get(pk=grant_id).link_node_id
        self.assertIsNotNone(alias_id)

        with mock.patch(
            "polyfile.apps.storage.node_access.delete_grant_alias",
            side_effect=RuntimeError("alias deletion failed"),
        ), self.assertRaises(RuntimeError):
            revoke_grant(NodeAccessGrant.objects.get(pk=grant_id))

        grant = NodeAccessGrant.objects.get(pk=grant_id)
        self.assertIsNone(grant.revoked_at)
        self.assertIsNotNone(grant.link_node_id)

    def test_leave_rolls_back_when_alias_deletion_fails(self) -> None:
        """A failed alias deletion must not leave the offer marked left with its alias around."""

        grant_id = self._offer(accept=True)

        with mock.patch(
            "polyfile.apps.storage.node_access.delete_grant_alias",
            side_effect=RuntimeError("alias deletion failed"),
        ), self.assertRaises(RuntimeError):
            leave_grant(self.recipient, grant_id)

        grant = NodeAccessGrant.objects.get(pk=grant_id)
        self.assertEqual(grant.state, NodeAccessGrant.State.ACCEPTED)
        self.assertIsNotNone(grant.link_node_id)

    def test_decline_keeps_access_absent_and_owner_sees_declined(self) -> None:
        grant_id = self._offer()
        self.assertEqual(self._act(grant_id, "decline").status_code, 200)
        self.assertEqual(self._node_response().status_code, 404)

        outgoing = self._outgoing(direction="outgoing")
        self.assertEqual(outgoing.json()["items"][0]["status"], "declined")

    def test_reoffer_after_decline_returns_pending(self) -> None:
        grant_id = self._offer()
        self._act(grant_id, "decline")
        grant = NodeAccessGrant.objects.get(pk=grant_id)

        self.client.force_login(self.owner)
        response = self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk}),
            data={"user_id": self.recipient.pk, "role": "viewer"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        grant.refresh_from_db()
        self.assertEqual(grant.state, "pending")
        self.assertIsNone(grant.revoked_at)

    def test_reoffer_after_left_returns_pending_and_recreates_alias(self) -> None:
        grant_id = self._offer(accept=True)
        alias_id = NodeAccessGrant.objects.get(pk=grant_id).link_node_id
        self.assertIsNotNone(alias_id)

        self.assertEqual(self._act(grant_id, "leave").status_code, 200)
        self.assertEqual(NodeAccessGrant.objects.get(pk=grant_id).state, "left")
        self.assertFalse(FsNode.objects.filter(pk=alias_id).exists())

        self.client.force_login(self.owner)
        response = self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk}),
            data={"user_id": self.recipient.pk, "role": "editor"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        grant = NodeAccessGrant.objects.get(pk=grant_id)
        self.assertEqual(grant.state, "pending")
        self.assertEqual(grant.role, NodeAccessGrant.Role.EDITOR)
        self.assertIsNone(grant.link_node_id)

        # Accepting the re-sent offer materializes a fresh alias.
        self.assertEqual(self._act(grant_id, "accept").status_code, 200)
        grant.refresh_from_db()
        self.assertIsNotNone(grant.link_node_id)
        self.assertTrue(FsNode.objects.filter(pk=grant.link_node_id).exists())

    @override_settings(POLYFILE_SHARING_OFFER_TTL_DAYS=1)
    def test_reoffer_refreshes_the_offer_ttl(self) -> None:
        """Re-sending an old offer must not produce an already-expired one."""

        grant_id = self._offer()
        self.assertEqual(self._act(grant_id, "decline").status_code, 200)
        NodeAccessGrant.objects.filter(pk=grant_id).update(
            created_at=timezone.now() - timedelta(days=2),
        )

        self.client.force_login(self.owner)
        response = self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk}),
            data={"user_id": self.recipient.pk, "role": "viewer"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response.json()["status"], "pending")

        offers = self._incoming(status="pending").json()["items"]
        self.assertEqual([item["id"] for item in offers], [grant_id])

    @override_settings(POLYFILE_SHARING_OFFER_TTL_DAYS=1)
    def test_accepting_an_expired_offer_is_rejected(self) -> None:
        grant_id = self._offer()
        NodeAccessGrant.objects.filter(pk=grant_id).update(
            created_at=timezone.now() - timedelta(days=2),
        )

        response = self._act(grant_id, "accept")
        self.assertEqual(response.status_code, 400, response.content)
        self.assertIn("expired", response.json()["detail"])
        grant = NodeAccessGrant.objects.get(pk=grant_id)
        self.assertEqual(grant.state, "pending")
        self.assertIsNone(grant.link_node_id)

    def test_leave_marks_grant_left(self) -> None:
        grant_id = self._offer(accept=True)
        self.assertEqual(self._node_response().status_code, 200)

        self.assertEqual(self._act(grant_id, "leave").status_code, 200)
        grant = NodeAccessGrant.objects.get(pk=grant_id)
        self.assertEqual(grant.state, NodeAccessGrant.State.LEFT)
        self.assertEqual(self._node_response().status_code, 404)

        outgoing = self._outgoing(direction="outgoing", status="left")
        self.assertEqual(outgoing.json()["items"][0]["status"], "left")

    def test_revoke_removes_access_and_is_visible_to_owner(self) -> None:
        grant_id = self._offer(accept=True)

        self.client.force_login(self.owner)
        revoked = self.client.delete(
            f"/api/v1/fs-node/{self.root.pk}/access-grants/{grant_id}/",
        )
        self.assertEqual(revoked.status_code, 204)
        self.assertEqual(self._node_response().status_code, 404)

        self.assertEqual(self._act(grant_id, "dismiss").status_code, 404)
        outgoing = self._outgoing(direction="outgoing", status="revoked")
        self.assertEqual(outgoing.json()["items"][0]["status"], "revoked")

        # Revoked grants are no longer shown to the recipient.
        incoming = self._incoming(direction="incoming", status="revoked")
        self.assertEqual(incoming.json()["items"], [])

    def test_reoffer_after_revoke_returns_pending(self) -> None:
        grant_id = self._offer(accept=True)
        self.client.force_login(self.owner)
        self.client.delete(f"/api/v1/fs-node/{self.root.pk}/access-grants/{grant_id}/")

        response = self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk}),
            data={"user_id": self.recipient.pk, "role": "viewer"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        grant = NodeAccessGrant.objects.get(pk=grant_id)
        self.assertEqual(grant.state, "pending")
        self.assertIsNone(grant.revoked_at)

    def test_patch_pending_offer_updates_role(self) -> None:
        grant_id = self._offer()
        self.client.force_login(self.owner)
        response = self.client.patch(
            f"/api/v1/fs-node/{self.root.pk}/access-grants/{grant_id}/",
            data={"role": "editor"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        grant = NodeAccessGrant.objects.get(pk=grant_id)
        self.assertEqual(grant.role, NodeAccessGrant.Role.EDITOR)
        self.assertEqual(grant.state, NodeAccessGrant.State.PENDING)
        self.assertFalse(grant.is_active)

    def test_patch_revoked_grant_is_rejected(self) -> None:
        grant_id = self._offer(accept=True)
        self.client.force_login(self.owner)
        self.client.delete(
            f"/api/v1/fs-node/{self.root.pk}/access-grants/{grant_id}/",
        )
        response = self.client.patch(
            f"/api/v1/fs-node/{self.root.pk}/access-grants/{grant_id}/",
            data={"role": "editor"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400, response.content)
        self.assertEqual(
            NodeAccessGrant.objects.get(pk=grant_id).role,
            NodeAccessGrant.Role.VIEWER,
        )

    def test_delete_pending_cancels_offer(self) -> None:
        grant_id = self._offer()
        self.client.force_login(self.owner)
        response = self.client.delete(
            f"/api/v1/fs-node/{self.root.pk}/access-grants/{grant_id}/",
        )
        self.assertEqual(response.status_code, 204)
        self.assertFalse(NodeAccessGrant.objects.filter(pk=grant_id).exists())

        pending = self._incoming(direction="incoming", status="pending")
        self.assertEqual(pending.json()["items"], [])

    def test_grant_on_file_is_rejected(self) -> None:
        file_node = FsNodeFileFactory(
            name="report.txt", owner=self.owner,
        )
        self.client.force_login(self.owner)
        response = self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": file_node.pk}),
            data={"user_id": self.recipient.pk, "role": "viewer"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400, response.content)
        self.assertFalse(NodeAccessGrant.objects.exists())

    def test_trashed_folder_hides_offer_and_access_until_restore(self) -> None:
        grant_id = self._offer(accept=True)
        trash_service.trash_fs_node(self.owner, self.root.pk)

        # A pending offer on a trashed folder is hidden.
        pending = self._incoming(direction="incoming", status="pending")
        self.assertEqual(pending.json()["items"], [])

        # Accept is rejected while the folder is in the trash.
        self.assertEqual(self._act(grant_id, "accept").status_code, 400)

        # The accepted grant is inactive and the owner sees "unavailable".
        self.assertEqual(self._node_response().status_code, 404)
        outgoing = self._outgoing(direction="outgoing", status="unavailable")
        self.assertEqual(outgoing.json()["items"][0]["status"], "unavailable")

        # Restoring the folder returns the access and re-materializes the
        # recipient's alias (it was removed when the subtree was trashed).
        trash_service.restore_fs_node(self.owner, self.root.pk)
        self.assertEqual(self._node_response().status_code, 200)

        grant = NodeAccessGrant.objects.get(pk=grant_id)
        self.assertIsNotNone(grant.link_node_id)
        self.assertTrue(FsNode.objects.filter(pk=grant.link_node_id).exists())

    def test_owner_is_visible_in_current(self) -> None:
        self._offer(accept=True)
        payload = self._node_response().json()
        self.assertEqual(payload["current"]["owner"], self.owner.full_name)

        self.client.force_login(self.owner)
        own = self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.root.pk}),
        )
        self.assertEqual(own.json()["current"]["owner"], self.owner.full_name)


class NodeAccessLimitsTests(TestCase):
    """Server-side offer ceilings: per pair, per recipient and per day."""

    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.owner = UserFactory()
        self.recipient = UserFactory()
        self.other_recipient = UserFactory()

    def _offer_to(self, recipient: User, *, node: FsNode | None = None) -> HttpResponse:
        node = node or FsNodeDirectoryFactory(
            name=f"dir-{uuid.uuid4().hex}",
            owner=self.owner,
        )
        response = self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": node.pk}),
            data={"user_id": recipient.pk, "role": "viewer"},
            content_type="application/json",
        )
        return response

    @override_settings(POLYFILE_SHARING_MAX_PENDING_PER_PAIR=2)
    def test_pair_limit(self) -> None:
        self.client.force_login(self.owner)
        self.assertEqual(self._offer_to(self.recipient).status_code, 201)
        self.assertEqual(self._offer_to(self.recipient).status_code, 201)
        fourth = self._offer_to(self.recipient)
        self.assertEqual(fourth.status_code, 400, fourth.content)

    @override_settings(POLYFILE_SHARING_MAX_PENDING_PER_RECIPIENT=2)
    def test_recipient_limit(self) -> None:
        self.client.force_login(self.owner)
        self.assertEqual(self._offer_to(self.recipient).status_code, 201)
        self.assertEqual(self._offer_to(self.recipient).status_code, 201)
        response = self._offer_to(self.recipient)
        self.assertEqual(response.status_code, 400, response.content)

    @override_settings(POLYFILE_SHARING_MAX_PENDING_PER_DAY=1)
    def test_daily_limit(self) -> None:
        self.client.force_login(self.owner)
        self.assertEqual(self._offer_to(self.recipient).status_code, 201)
        response = self._offer_to(self.other_recipient)
        self.assertEqual(response.status_code, 400, response.content)
        self.assertIn("daily limit", response.json()["detail"])

    @override_settings(POLYFILE_SHARING_MAX_PENDING_PER_DAY=1)
    def test_reoffer_counts_against_the_daily_limit(self) -> None:
        """A decline/re-offer loop must not bypass the daily ceiling."""

        self.client.force_login(self.owner)
        node = FsNodeDirectoryFactory(
            name=f"dir-{uuid.uuid4().hex}", owner=self.owner,
        )
        first = self._offer_to(self.recipient, node=node)
        self.assertEqual(first.status_code, 201, first.content)

        self.client.force_login(self.recipient)
        self.assertEqual(
            self.client.post(reverse(
                "node_access_grant_action",
                kwargs={"grant_id": first.json()["id"], "action": "decline"},
            )).status_code,
            200,
        )

        self.client.force_login(self.owner)
        again = self._offer_to(self.recipient, node=node)
        self.assertEqual(again.status_code, 400, again.content)
        self.assertIn("daily limit", again.json()["detail"])

    @override_settings(POLYFILE_SHARING_OFFER_TTL_DAYS=0)
    def test_expired_offer_is_hidden_and_visible_to_owner(self) -> None:
        self.client.force_login(self.owner)
        response = self._offer_to(self.recipient)
        self.assertEqual(response.status_code, 201, response.content)

        self.client.force_login(self.recipient)
        pending = self.client.get(
            reverse("node_access_grants"),
            {"direction": "incoming", "status": "pending"},
        )
        self.assertEqual(pending.json()["items"], [])
        expired = self.client.get(
            reverse("node_access_grants"),
            {"direction": "incoming", "status": "expired"},
        )
        self.assertEqual(expired.json()["items"], [])

        self.client.force_login(self.owner)
        outgoing = self.client.get(
            reverse("node_access_grants"),
            {"direction": "outgoing", "status": "expired"},
        )
        self.assertEqual(outgoing.json()["items"][0]["status"], "expired")


class NodeAccessRestrictionsTests(TestCase):
    """Privacy setting, blocking and its symmetric teardown."""

    NEUTRAL_DETAIL = "This user can not receive sharing offers"

    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.owner = UserFactory()
        self.recipient = UserFactory()
        self.root = FsNodeDirectoryFactory(
            name="shared-root", owner=self.owner,
        )

    def _offer(self) -> HttpResponse:
        self.client.force_login(self.owner)
        return self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk}),
            data={"user_id": self.recipient.pk, "role": "viewer"},
            content_type="application/json",
        )

    def _accept(self, grant_id: str) -> HttpResponse:
        self.client.force_login(self.recipient)
        return self.client.post(reverse(
            "node_access_grant_action",
            kwargs={"grant_id": grant_id, "action": "accept"},
        ))

    def _block(self, blocker: User, blocked_user: User) -> HttpResponse:
        self.client.force_login(blocker)
        return self.client.post(
            reverse("me_blocks"),
            data={"username": blocked_user.username},
            content_type="application/json",
        )

    def _who_can_share(self, user: User, value: str) -> HttpResponse:
        self.client.force_login(user)
        return self.client.patch(
            reverse("me_settings_privacy"),
            data={"who_can_share": value},
            content_type="application/json",
        )

    def test_who_can_share_nobody_rejects_offers(self) -> None:
        self.assertEqual(
            self._who_can_share(self.recipient, "nobody").status_code, 200,
        )
        response = self._offer()
        self.assertEqual(response.status_code, 400, response.content)
        self.assertEqual(response.json()["detail"], self.NEUTRAL_DETAIL)

    def test_blocked_sender_receives_neutral_answer(self) -> None:
        self.assertEqual(self._block(self.recipient, self.owner).status_code, 201)
        response = self._offer()
        self.assertEqual(response.status_code, 400, response.content)
        self.assertEqual(response.json()["detail"], self.NEUTRAL_DETAIL)

    def test_block_tears_down_access_in_both_directions(self) -> None:
        # Owner -> recipient: one accepted grant, one pending offer.
        offer_response = self._offer()
        self.assertEqual(self._accept(offer_response.json()["id"]).status_code, 200)
        second_dir = FsNodeDirectoryFactory(
            name=f"owner-dir-{uuid.uuid4().hex}", owner=self.owner,
        )
        self.client.force_login(self.owner)
        second_offer = self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": second_dir.pk}),
            data={"user_id": self.recipient.pk, "role": "viewer"},
            content_type="application/json",
        )
        self.assertEqual(second_offer.status_code, 201, second_offer.content)

        # Recipient -> owner: a pending offer for one of their own folders.
        other_dir = FsNodeDirectoryFactory(
            name="recipients-dir", owner=self.recipient,
        )
        self.client.force_login(self.recipient)
        reverse_offer = self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": other_dir.pk}),
            data={"user_id": self.owner.pk, "role": "viewer"},
            content_type="application/json",
        )
        self.assertEqual(reverse_offer.status_code, 201, reverse_offer.content)

        self.assertEqual(self._block(self.owner, self.recipient).status_code, 201)

        # Accepted grants are deleted, pending offers become declined.
        self.assertEqual(
            NodeAccessGrant.objects.filter(state=NodeAccessGrant.State.ACCEPTED).count(),
            0,
        )
        self.assertEqual(
            NodeAccessGrant.objects.filter(state=NodeAccessGrant.State.DECLINED).count(),
            2,
        )

        # No more offers in either direction.
        self.assertEqual(self._offer().status_code, 400)
        self.client.force_login(self.recipient)
        self.assertEqual(self.client.post(
            reverse("node_access_grants_by_node", kwargs={"node_id": other_dir.pk}),
            data={"user_id": self.owner.pk, "role": "viewer"},
            content_type="application/json",
        ).status_code, 400)

    def test_block_rolls_back_when_the_teardown_fails(self) -> None:
        """A failed teardown must not leave a block that skips it on retry."""

        with mock.patch(
            "polyfile.apps.storage.node_access.apply_block_effects",
            side_effect=RuntimeError("teardown failed"),
        ), self.assertRaises(RuntimeError):
            self._block(self.owner, self.recipient)

        self.assertFalse(
            UserBlock.objects.filter(
                owner=self.owner, blocked=self.recipient,
            ).exists(),
        )

    def test_unblock_does_not_restore_access(self) -> None:
        grant_id = self._offer().json()["id"]
        self.assertEqual(self._accept(grant_id).status_code, 200)
        self.assertEqual(self._block(self.owner, self.recipient).status_code, 201)

        self.client.force_login(self.owner)
        blocks = self.client.get(reverse("me_blocks"))
        block_id = blocks.json()["items"][0]["id"]
        self.assertEqual(
            self.client.delete(
                reverse("me_block_detail", kwargs={"block_id": block_id}),
            ).status_code,
            204,
        )

        self.client.force_login(self.recipient)
        self.assertEqual(self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.root.pk}),
        ).status_code, 404)


@override_settings(POLYFILE_SHARING_DISABLED=True)
class SharingDisabledTests(TestCase):
    """The feature flag hides the sharing API behind 404."""

    def setUp(self) -> None:
        self.storage = TEST_STORAGE_KEY
        self.owner = UserFactory()
        self.root = FsNodeDirectoryFactory(
            name="shared-root", owner=self.owner,
        )

    def test_endpoints_answer_404(self) -> None:
        self.client.force_login(self.owner)
        self.assertEqual(
            self.client.get(reverse("node_access_grants")).status_code, 404,
        )
        self.assertEqual(
            self.client.post(
                reverse("node_access_grants_by_node", kwargs={"node_id": self.root.pk}),
                data={"user_id": self.owner.pk, "role": "viewer"},
                content_type="application/json",
            ).status_code,
            404,
        )

    def test_recipient_actions_answer_404(self) -> None:
        """A stale offer must not be acceptable while the feature is off."""

        recipient = UserFactory()
        grant = NodeAccessGrant.objects.create(
            node=self.root,
            user=recipient,
            created_by=self.owner,
            role=NodeAccessGrant.Role.VIEWER,
        )
        self.client.force_login(recipient)
        self.assertEqual(
            self.client.post(
                reverse(
                    "node_access_grant_action",
                    kwargs={"grant_id": grant.pk, "action": "accept"},
                ),
            ).status_code,
            404,
        )

