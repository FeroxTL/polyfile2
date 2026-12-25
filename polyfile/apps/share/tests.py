import json
import os
import tempfile
import uuid
from datetime import datetime, timedelta
from io import BytesIO
from unittest import mock
from urllib.parse import urlsplit

from django.http.response import StreamingHttpResponse
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils.timezone import now
from PIL import Image

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.share.factories import SharedNodeFactory
from polyfile.apps.share.models import SharedNode, ShareDownload
from polyfile.apps.share.services import create_public_share
from polyfile.apps.share.utils import (
    offset_to_time,
    share_archive_url,
    share_download_url,
    share_preview_url,
)
from polyfile.apps.storage import preview_service
from polyfile.apps.storage.archive_backend import get_archive_backend
from polyfile.apps.storage.factories import (
    FsNodeArchiveJobFactory,
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
    use_storage,
)
from polyfile.apps.storage.handler import fs_storages
from polyfile.apps.storage.models import FsNode, FsNodeArchiveJob, PreviewGenerationLease
from polyfile.contrib.backends.file_system_backend.backend import FileSystemBackend
from polyfile.contrib.backends.utils import get_storage_path


class ShareBaseTest(TestCase):
    """Shared fixtures for share tests."""

    def setUp(self) -> None:
        """Set up a real local-disk storage, users and a small tree."""
        super().setUp()
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)

        self.owner = UserFactory(username="share_owner")

        self.storage = self.enterContext(
            use_storage(self.temp_dir.name, backend=get_storage_path(FileSystemBackend)),
        )

        self.root_dir = FsNodeDirectoryFactory(
            name="root_dir",
            owner=self.owner,
        )
        self.child_file = FsNodeFileFactory(
            name="notes.txt",
            owner=self.owner,
            size=5,
            parent=self.root_dir,
            mime_type="text/plain",
        )
        self.child_file.object_key = "notes.txt"
        self.child_file.save(update_fields=["object_key"])
        fs_storages[self.child_file.storage_key].save("notes.txt", BytesIO(b"hello"))
        self.child_dir = FsNodeDirectoryFactory(
            name="nested",
            owner=self.owner,
            parent=self.root_dir,
        )


class ShareCreationTests(ShareBaseTest):
    def setUp(self) -> None:
        """Test setUp."""
        super().setUp()
        self.other_user = UserFactory(username="other_user")

    def _create_by_id(self, node_id: uuid.UUID) -> object:
        return self.client.post(
            reverse("share-list"),
            data=json.dumps({"node_id": str(node_id)}),
            content_type="application/json",
        )

    def test_create_share_success(self) -> None:
        """Verify that user_a can create a share for root_dir."""
        share = create_public_share(self.owner, self.root_dir)

        self.assertIsInstance(share, SharedNode)
        self.assertEqual(share.owner, self.owner)
        self.assertEqual(share.root_fs_node, self.root_dir)

    def test_reactivate_revoked_share(self) -> None:
        """Test that sharing again reactivates and resets the existing share."""
        self.client.force_login(self.owner)

        # Create and revoke/expire share
        share = create_public_share(self.owner, self.root_dir)
        old_token = share.token
        share.revoked_at = now()
        share.expires_at = now() - timedelta(days=1)
        share.save()

        # Create share again for same node
        response = self._create_by_id(self.root_dir.pk)
        self.assertEqual(response.status_code, 200)
        share.refresh_from_db()
        self.assertNotEqual(share.token, old_token)
        self.assertDictEqual(
            response.json(),
            {
                "id": str(share.token),
                "url": mock.ANY,
                "status": "active",
                "expires_at": None,
                "revoked_at": None,
                "root_fs_node": {
                    "id": str(share.root_fs_node.id),
                    "name": "root_dir",
                    "type": "directory",
                },
                "created_at": share.created_at.isoformat(),
            }, response.json()
        )
        self.assertIn(f"/s/{share.token}/", response.json()["url"])

        # It should be the same share object
        self.assertEqual(SharedNode.objects.count(), 1)
        self.assertIsNone(share.revoked_at)
        self.assertIsNone(share.expires_at)

    def test_create_share_keeps_active_token(self) -> None:
        """Repeated create requests for an active share return the same link."""
        self.client.force_login(self.owner)

        first = self._create_by_id(self.root_dir.pk)
        second = self._create_by_id(self.root_dir.pk)

        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(first.json()["id"], second.json()["id"])
        self.assertEqual(SharedNode.objects.count(), 1)

    def test_create_share_view(self) -> None:
        """Test create share."""
        self.client.force_login(self.owner)
        response = self._create_by_id(self.root_dir.pk)

        self.assertEqual(response.status_code, 200)
        share = SharedNode.objects.get(root_fs_node=self.root_dir)
        self.assertDictEqual(
            response.json(),
            {
                "id": str(share.token),
                "url": mock.ANY,
                "status": "active",
                "expires_at": None,
                "revoked_at": None,
                "root_fs_node": {
                    "id": str(share.root_fs_node.id),
                    "name": "root_dir",
                    "type": "directory",
                },
                "created_at": share.created_at.isoformat(),
            },
        )
        self.assertIn(f"/s/{share.token}/", response.json()["url"])


class ShareCreateByIdTests(ShareBaseTest):
    """`POST /api/shares/` with `{node_id}` — the UUID-identity share creation."""

    def setUp(self) -> None:
        super().setUp()
        self.other_user = UserFactory(username="share_by_id_other")
        self.client.force_login(self.owner)

    def _create(self, body: dict, **kwargs) -> object:
        return self.client.post(
            reverse("share-list"),
            data=json.dumps(body),
            content_type="application/json",
            **kwargs,
        )

    def test_create_share_by_node_id(self) -> None:
        response = self._create({"node_id": str(self.root_dir.pk)})
        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()
        share = SharedNode.objects.get(root_fs_node=self.root_dir)
        self.assertEqual(data["id"], str(share.token))
        self.assertEqual(data["status"], "active")
        self.assertIn(f"/s/{share.token}/", data["url"])

    def test_create_share_is_idempotent(self) -> None:
        first = self._create({"node_id": str(self.root_dir.pk)})
        second = self._create({"node_id": str(self.root_dir.pk)})
        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(first.json()["id"], second.json()["id"])
        self.assertEqual(SharedNode.objects.count(), 1)

    def test_create_share_with_expiration(self) -> None:
        response = self._create({
            "node_id": str(self.root_dir.pk),
            "expires_at": "2030-01-01T00:00:00",
        })
        self.assertEqual(response.status_code, 200, response.content)
        self.assertIsNotNone(response.json()["expires_at"])

    def test_create_share_for_foreign_node_is_not_found(self) -> None:
        foreign = FsNodeDirectoryFactory(
            name="foreign", owner=self.other_user,
        )
        response = self._create({"node_id": str(foreign.pk)})
        self.assertEqual(response.status_code, 404)
        self.assertFalse(SharedNode.objects.filter(root_fs_node=foreign).exists())

    def test_create_share_for_tombstoned_node_is_not_found(self) -> None:
        self.root_dir.deleted_at = now()
        self.root_dir.save(update_fields=["deleted_at"])
        self.assertEqual(self._create({"node_id": str(self.root_dir.pk)}).status_code, 404)

    def test_create_share_with_unknown_node_is_not_found(self) -> None:
        self.assertEqual(self._create({"node_id": str(uuid.uuid4())}).status_code, 404)

    def test_create_share_with_invalid_body_is_rejected(self) -> None:
        self.assertEqual(self._create({}).status_code, 400)
        self.assertEqual(self._create({"node_id": "not-a-uuid"}).status_code, 400)

    def test_create_share_with_invalid_json_is_rejected(self) -> None:
        response = self.client.post(
            reverse("share-list"),
            data="{invalid",
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["error_id"], "BadRequest")


class ShareRevocationTests(ShareBaseTest):
    """Revocation must be owner-scoped, soft, and invalidate the public URL."""

    def setUp(self) -> None:
        """Create an active share and a second user."""
        super().setUp()
        self.other_user = UserFactory(username="share_other_user")
        self.share = SharedNodeFactory(owner=self.owner, root_fs_node=self.root_dir)

    @staticmethod
    def _revoke_url(share_token: str | uuid.UUID) -> str:
        return reverse("share-api-revoke", kwargs={"share_token": str(share_token)})

    def test_revoke_share_is_a_soft_delete(self) -> None:
        """A successful revoke keeps the row but marks it as revoked."""
        self.client.force_login(self.owner)

        response = self.client.post(self._revoke_url(self.share.token))

        self.assertEqual(response.status_code, 204)
        self.share.refresh_from_db()
        self.assertIsNotNone(self.share.revoked_at)
        self.assertFalse(self.share.is_active)
        self.assertEqual(SharedNode.objects.count(), 1)

    def test_revoke_share_is_idempotent(self) -> None:
        """Revoking an already revoked share keeps the original timestamp."""
        self.client.force_login(self.owner)

        self.assertEqual(self.client.post(self._revoke_url(self.share.token)).status_code, 204)
        self.share.refresh_from_db()
        revoked_at = self.share.revoked_at
        
        self.assertEqual(self.client.post(self._revoke_url(self.share.token)).status_code, 204)
        self.share.refresh_from_db()
        self.assertEqual(self.share.revoked_at, revoked_at)

    def test_revoke_share_of_another_user_is_not_found(self) -> None:
        """A user cannot revoke somebody else's share by guessing its token."""
        self.client.force_login(self.other_user)

        response = self.client.post(self._revoke_url(self.share.token))

        self.assertEqual(response.status_code, 404)
        self.share.refresh_from_db()
        self.assertIsNone(self.share.revoked_at)

    def test_revoked_share_url_stops_working(self) -> None:
        """The old public URL must return 404 immediately after revocation."""
        self.client.force_login(self.owner)
        self.assertEqual(self.client.post(self._revoke_url(self.share.token)).status_code, 204)
        self.client.logout()

        response = self.client.get(reverse(
            "share-api-detail-path",
            kwargs={"share_token": str(self.share.token), "path": "/"},
        ))

        self.assertEqual(response.status_code, 404)

    def test_recreate_after_revoke_rotates_token(self) -> None:
        """Sharing again after revoke returns a new link and no longer revoked share."""
        self.client.force_login(self.owner)
        old_token = self.share.token
        self.assertEqual(self.client.post(self._revoke_url(old_token)).status_code, 204)

        response = self.client.post(
            reverse("share-list"),
            data=json.dumps({"node_id": str(self.root_dir.pk)}),
            content_type="application/json",
        )

        self.share.refresh_from_db()
        self.assertEqual(response.status_code, 200)
        self.assertNotEqual(self.share.token, old_token)
        self.assertEqual(response.json()["id"], str(self.share.token))
        self.assertIsNone(self.share.revoked_at)
        self.assertTrue(self.share.is_active)


class ShareActiveManagerTests(TestCase):
    """
    Pin the expiry semantics of ``SharedNode.active`` (defect D6).

    The manager and the ``is_active`` property must agree. Today the manager's filter is
    ``expires_at__lte=now``, which *excludes* every share that has not expired yet, so a
    valid non-expiring-in-the-future share is invisible to ``.active.get()`` and the whole
    share API answers 404.
    """

    def test_share_without_expiry_is_active(self) -> None:
        """A share with no ``expires_at`` is active and visible through the manager."""
        share = SharedNodeFactory(expires_at=None)

        self.assertEqual(SharedNode.active.get(token=share.token), share)
        self.assertTrue(share.is_active)
        self.assertIsNone(share.expires_at)

    def test_share_with_future_expiry_is_active(self) -> None:
        """A share with a future ``expires_at`` is active and visible through the manager."""
        share = SharedNodeFactory(expires_at=now() + timedelta(days=1))

        self.assertTrue(share.is_active)
        self.assertEqual(SharedNode.active.get(token=share.token), share)
        self.assertTrue(share.expires_at > now())

    def test_share_expired_in_the_past_is_inactive(self) -> None:
        """A share whose ``expires_at`` has passed is not active."""
        share = SharedNodeFactory(expires_at=now() - timedelta(days=1))

        self.assertFalse(share.is_active)
        self.assertTrue(share.expires_at < now())
        with self.assertRaises(SharedNode.DoesNotExist):
            SharedNode.active.get(token=share.token)

    def test_revoked_share(self) -> None:
        """A revoked share is not active even when it has no expiry."""
        share = SharedNodeFactory(revoked_at=now())

        self.assertFalse(share.is_active)
        with self.assertRaises(SharedNode.DoesNotExist):
            SharedNode.active.get(token=share.token)

        # Clearing ``revoked_at`` makes the share visible to the manager again.
        share.revoked_at = None
        share.save(update_fields=("revoked_at",))

        self.assertTrue(share.is_active)
        self.assertEqual(SharedNode.active.get(token=share.token), share)


# Repeated requests from the single test IP must not trip the rate limit;
# throttling itself is exercised by ShareRateLimitTests.
@override_settings(POLYFILE_SHARE_RATE_LIMIT_PER_MINUTE=0)
class ShareDetailApiTests(ShareBaseTest):
    """
    Pin the contract of ``GET /api/shares/details/<share_token>/<path>``.

    This is the endpoint the public SPA consumes. It must work for an anonymous visitor
    (D2), return a serializable payload (D3), walk the tree correctly (D4, D5), speak the
    same ``type`` vocabulary as the storage API (D7), and hand out signed download links
    (D10).
    """
    maxDiff = None

    @staticmethod
    def _api_url(share_token: str | uuid.UUID, path: str = "/") -> str:
        return reverse("share-api-detail-path", kwargs={"share_token": str(share_token), "path": path})

    def test_share_not_found(self) -> None:
        """Check invalid share link."""
        share = SharedNodeFactory(owner=self.owner, root_fs_node=self.root_dir, revoked_at=now())
        self.client.logout()
        response = self.client.get(self._api_url(share.token, "/"))
        self.assertEqual(response.status_code, 404)
        self.assertDictEqual(
            response.json(),
            {
                "description": "Not found.",
                "detail": f"Share with token {share.token} does not exist.",
                "error_id": "NotFound",
            },
        )

    def test_inactive_share(self) -> None:
        """Check invalid share link."""
        share = SharedNodeFactory(owner=self.owner, root_fs_node=self.root_dir, revoked_at=now())
        self.client.logout()
        response = self.client.get(self._api_url(share.token, "/"))
        self.assertEqual(response.status_code, 404)
        self.assertDictEqual(
            response.json(),
            {
                "description": "Not found.",
                "detail": f"Share with token {share.token} does not exist.",
                "error_id": "NotFound",
            },
        )

    def test_download_inactive_file_share(self) -> None:
        """Check download link in invalid share."""
        share = SharedNodeFactory(owner=self.owner, root_fs_node=self.root_dir, revoked_at=now())
        self.client.force_login(self.owner)
        file_response = self.client.get(share_download_url(share.token, self.child_file.id))
        self.assertEqual(file_response.status_code, 404)
        # TODO check response.json()

    def test_download_invalid_url_sign(self) -> None:
        """Check download link sign."""
        share = SharedNodeFactory(owner=self.owner, root_fs_node=self.root_dir)
        self.client.force_login(self.owner)
        with mock.patch("polyfile.apps.share.utils.generate_download_token", return_value="foo"):
            file_response = self.client.get(share_download_url(share.token, self.child_file.id))
        self.assertEqual(file_response.status_code, 404)
        # TODO check response.json()

    def test_download_active_directory_share(self) -> None:
        """Check download directory in share."""
        share = SharedNodeFactory(owner=self.owner, root_fs_node=self.root_dir)
        self.client.force_login(self.owner)
        file_response = self.client.get(share_download_url(share.token, self.root_dir.id))
        self.assertEqual(file_response.status_code, 303)
        self.assertIn("/s/archive/", file_response["Location"])

    def test_download_moved_out_of_share_is_rejected(self) -> None:
        """A signed download URL stops working once the file leaves the subtree."""
        share = SharedNodeFactory(owner=self.owner, root_fs_node=self.root_dir)

        outside_dir = FsNodeDirectoryFactory(
            name="outside", owner=self.owner
        )
        self.child_file.parent_id = outside_dir.pk
        self.child_file.save(update_fields=["parent_id"])

        file_response = self.client.get(share_download_url(share.token, self.child_file.id))
        self.assertEqual(file_response.status_code, 404)

        # Control: siblings that stayed inside the subtree still download,
        # so the containment check does not over-revoke.
        sibling = FsNodeFileFactory(
            name="sibling.txt",
            owner=self.owner,
            parent=self.root_dir,
            mime_type="text/plain",
            size=len(b"sib"),
        )
        sibling.object_key = "sibling.txt"
        sibling.save(update_fields=["object_key"])
        fs_storages[sibling.storage_key].save("sibling.txt", BytesIO(b"sib"))

        sibling_response = self.client.get(share_download_url(share.token, sibling.pk))
        self.assertEqual(sibling_response.status_code, 200)
        body = b"".join(sibling_response.streaming_content)
        self.assertEqual(body, b"sib")
        # Consume and close the served file so teardown can delete the temp
        # storage on Windows.
        sibling_response.close()

    def test_root_details_are_publicly_accessible(self) -> None:
        """Check that anonymous visitor gets the root node and its children in payload."""
        share = SharedNodeFactory(owner=self.owner, root_fs_node=self.root_dir)
        self.client.logout()
        response = self.client.get(self._api_url(share.token, "/"))
        self.assertEqual(response.status_code, 200)

        self.assertDictEqual(
            response.json(),
            {
                "current": {
                    "id": str(self.root_dir.pk),
                    "parent_id": None,
                    "name": self.root_dir.name,
                    "type": FsNode.TypeChoices.DIRECTORY.value,
                    "link_target_id": None,
                    "link_state": None,
                    "created_at": self.root_dir.created_at.isoformat(),
                    "modified_at": self.root_dir.modified_at.isoformat(),
                    "size": 0,
                    "mime_type": "",
                    "md5": "",
                    "file": "",
                    "download_url": mock.ANY,
                    "preview_urls": {},
                    "owner": None,
                    "shared_with_count": None,
                },
                "ancestors": [],
                "children": [
                    {
                        "id": str(self.child_dir.pk),
                        "parent_id": str(self.root_dir.pk),
                        "created_at": self.child_dir.created_at.isoformat(),
                        "download_url": "",
                        "file": "",
                        "link_target_id": None,
                        "link_state": None,
                        "md5": "",
                        "mime_type": "",
                        "modified_at": self.child_dir.modified_at.isoformat(),
                        "name": self.child_dir.name,
                        "preview_urls": {},
                        "size": 0,
                        "type": FsNode.TypeChoices.DIRECTORY.value,
                    },
                    {
                        "id": str(self.child_file.pk),
                        "parent_id": str(self.root_dir.pk),
                        "created_at": self.child_file.created_at.isoformat(),
                        "download_url": mock.ANY,
                        "file": "notes.txt",
                        "link_target_id": None,
                        "link_state": None,
                        "md5": self.child_file.md5,
                        "mime_type": self.child_file.mime_type,
                        "modified_at": self.child_file.modified_at.isoformat(),
                        "name": self.child_file.name,
                        "preview_urls": {},
                        "size": self.child_file.size,
                        "type": FsNode.TypeChoices.FILE.value,
                    },
                ],
                "next_cursor": None,
            },
        )

        file_response = self.client.get(response.json()["children"][1]["download_url"])
        self.assertIsInstance(file_response, StreamingHttpResponse)
        file_response.close()

    def test_only_shared_root_directory_has_archive_url(self) -> None:
        """The root can be archived, nested directories cannot."""
        share = SharedNodeFactory(owner=self.owner, root_fs_node=self.root_dir)
        self.client.logout()
        response = self.client.get(self._api_url(share.token, "/"))
        data = response.json()

        self.assertEqual(
            data["current"]["download_url"],
            share_download_url(share.token, self.root_dir.id),
        )
        child_directories = [
            child
            for child in data["children"]
            if child["type"] == FsNode.TypeChoices.DIRECTORY.value
        ]
        self.assertTrue(child_directories)
        for child in child_directories:
            self.assertEqual(child["download_url"], "")

    def test_child_details_are_publicly_accessible(self) -> None:
        """Check that anonymous visitor gets the root node and its children in payload."""
        share = SharedNodeFactory(owner=self.owner, root_fs_node=self.root_dir)
        nested_node = FsNodeFileFactory(
            name="notes1.txt",
            owner=self.owner,
            size=5,
            parent=self.child_dir,
            mime_type="text/plain",
        )
        nested_node.object_key = "notes1.txt"
        nested_node.save(update_fields=["object_key"])
        fs_storages[nested_node.storage_key].save("notes1.txt", BytesIO(b"hello"))

        self.client.logout()
        response = self.client.get(self._api_url(share.token, f"/{self.child_dir.name}"))
        self.assertEqual(response.status_code, 200)

        self.assertDictEqual(
            response.json(),
            {
                "current": {
                    "id": str(self.child_dir.pk),
                    "parent_id": str(self.root_dir.pk),
                    "name": self.child_dir.name,
                    "type": FsNode.TypeChoices.DIRECTORY.value,
                    "link_target_id": None,
                    "link_state": None,
                    "created_at": self.child_dir.created_at.isoformat(),
                    "modified_at": self.child_dir.modified_at.isoformat(),
                    "size": 0,
                    "mime_type": "",
                    "md5": "",
                    "file": "",
                    "download_url": "",
                    "preview_urls": {},
                    "owner": None,
                    "shared_with_count": None,
                },
                "ancestors": [
                    {"id": str(self.root_dir.pk), "name": self.root_dir.name},
                ],
                "children": [
                    {
                        "id": str(nested_node.pk),
                        "parent_id": str(self.child_dir.pk),
                        "created_at": nested_node.created_at.isoformat(),
                        "download_url": mock.ANY,
                        "file": nested_node.object_key,
                        "link_target_id": None,
                        "link_state": None,
                        "md5": nested_node.md5,
                        "mime_type": nested_node.mime_type,
                        "modified_at": nested_node.modified_at.isoformat(),
                        "name": nested_node.name,
                        "preview_urls": {},
                        "size": nested_node.size,
                        "type": FsNode.TypeChoices.FILE.value,
                    },
                ],
                "next_cursor": None,
            },
        )

        file_response = self.client.get(response.json()["children"][0]["download_url"])
        self.assertIsInstance(file_response, StreamingHttpResponse)
        file_response.close()


# Repeated requests from the single test IP must not trip the rate limit;
# throttling itself is exercised by ShareRateLimitTests in apps/share/tests.
@override_settings(POLYFILE_SHARE_RATE_LIMIT_PER_MINUTE=0)
class SharePreviewTests(ShareBaseTest):
    """Tests for the signed public preview endpoint ``/s/preview/...``."""

    def setUp(self) -> None:
        super().setUp()
        from pathlib import Path

        self.preview_dir = Path(self.enterContext(tempfile.TemporaryDirectory())) / "previews"

        buffer = BytesIO()
        image = Image.new("RGB", (800, 600), "green")
        image.save(buffer, "JPEG")
        buffer.seek(0)

        self.image_node = FsNodeFileFactory(
            name="photo.jpg",
            owner=self.owner,
            size=len(buffer.getvalue()),
            parent=self.root_dir,
            mime_type="image/jpeg",
            md5="p" * 32,
        )
        self.image_node.object_key = "photo.jpg"
        self.image_node.save(update_fields=["object_key"])
        fs_storages[self.image_node.storage_key].save("photo.jpg", buffer)

        share = SharedNodeFactory(owner=self.owner, root_fs_node=self.root_dir)
        self.share = share

        override = override_settings(POLYFILE_PREVIEW_DIR=str(self.preview_dir))
        override.enable()
        self.addCleanup(override.disable)

    def _preview_url(self, variant: str = "thumb") -> str:
        return share_preview_url(self.share.token, self.image_node.pk, variant)

    def test_share_preview_is_publicly_accessible(self) -> None:
        self.client.logout()

        response = self.client.get(self._preview_url())

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "image/webp")
        body = b"".join(response.streaming_content)
        self.assertEqual(body[8:12], b"WEBP")
        response.close()

    def test_share_preview_is_cached_on_disk(self) -> None:
        self.client.logout()
        response = self.client.get(self._preview_url())
        response.close()
        self.assertTrue((self.preview_dir / "thumb" / f"{'p' * 32}.webp").is_file())

    def test_share_preview_while_generating_returns_locked(self) -> None:
        self.client.logout()
        lease = PreviewGenerationLease.objects.create(
            content_key="p" * 32,
            variant="thumb",
            token=uuid.uuid4(),
            expires_at=now() + timedelta(minutes=5),
        )

        response = self.client.get(self._preview_url())

        self.assertEqual(response.status_code, 423)
        self.assertEqual(
            response["Retry-After"],
            str(preview_service.PREVIEW_RETRY_AFTER_SECONDS),
        )
        self.assertEqual(response["Cache-Control"], "no-store")

        lease.delete()
        retry = self.client.get(self._preview_url())
        self.assertEqual(retry.status_code, 200)
        retry.close()

    def test_invalid_signature_is_rejected(self) -> None:
        self.client.logout()
        response = self.client.get(self._preview_url()[:-16] + "0" * 16)
        self.assertEqual(response.status_code, 404)

    def test_revoked_share_is_rejected(self) -> None:
        self.share.revoked_at = now()
        self.share.save(update_fields=["revoked_at"])
        self.client.logout()

        response = self.client.get(self._preview_url())

        self.assertEqual(response.status_code, 404)

    def test_expired_share_is_rejected(self) -> None:
        self.share.expires_at = now() - timedelta(minutes=1)
        self.share.save(update_fields=["expires_at"])
        self.client.logout()

        response = self.client.get(self._preview_url())

        self.assertEqual(response.status_code, 404)

    def test_trashed_node_is_rejected(self) -> None:
        self.image_node.trashed_at = now()
        self.image_node.save(update_fields=["trashed_at"])
        self.client.logout()

        response = self.client.get(self._preview_url())

        self.assertEqual(response.status_code, 404)

    def test_moved_out_of_subtree_is_rejected(self) -> None:
        """A signed preview URL stops working once the node leaves the subtree."""
        outside_dir = FsNodeDirectoryFactory(
            name="outside", owner=self.owner
        )
        self.image_node.parent_id = outside_dir.pk
        self.image_node.save(update_fields=["parent_id"])

        self.client.logout()
        response = self.client.get(self._preview_url())
        self.assertEqual(response.status_code, 404)

    def test_unknown_variant_is_rejected(self) -> None:
        self.client.logout()
        response = self.client.get(self._preview_url("huge"))
        self.assertEqual(response.status_code, 404)

    def test_previews_disabled_returns_not_found(self) -> None:
        self.client.logout()
        with override_settings(POLYFILE_PREVIEW_ENABLED=False):
            response = self.client.get(self._preview_url())
        self.assertEqual(response.status_code, 404)

    def test_non_previewable_node_returns_not_found(self) -> None:
        self.client.logout()
        response = self.client.get(share_preview_url(self.share.token, self.child_file.pk, "thumb"))
        self.assertEqual(response.status_code, 404)

    def test_share_listing_contains_signed_preview_urls(self) -> None:
        self.client.logout()

        response = self.client.get(reverse(
            "share-api-detail-path",
            kwargs={"share_token": str(self.share.token), "path": "/"},
        ))

        self.assertEqual(response.status_code, 200)
        children = {child["name"]: child for child in response.json()["children"]}
        image_urls = children["photo.jpg"]["preview_urls"]
        self.assertEqual(set(image_urls), {"thumb", "small", "medium", "large"})
        self.assertEqual(image_urls["thumb"], share_preview_url(self.share.token, self.image_node.pk, "thumb"))
        self.assertEqual(children["notes.txt"]["preview_urls"], {})
        self.assertEqual(response.json()["current"]["preview_urls"], {})


@override_settings(POLYFILE_SHARE_RATE_LIMIT_PER_MINUTE=2)
class ShareRateLimitTests(ShareBaseTest):
    """Throttling of anonymous public-share requests (rate-limit middleware)."""

    def setUp(self) -> None:
        """Set up a unique client IP per test so locmem counters cannot leak between tests."""
        super().setUp()
        self.enterContext(
            mock.patch(
                "polyfile.apps.share.middleware.get_client_ip_address",
                return_value=str(uuid.uuid4()),
            )
        )

    def _detail_url(self, share: SharedNode) -> str:
        return reverse("share-api-detail-path", kwargs={"share_token": str(share.token), "path": "/"})

    def test_limit_enforced_and_retry_after(self) -> None:
        url = self._detail_url(create_public_share(self.owner, self.root_dir))
        self.assertEqual(self.client.get(url).status_code, 200)
        self.assertEqual(self.client.get(url).status_code, 200)
        response = self.client.get(url)
        self.assertEqual(response.status_code, 429)
        self.assertIn("Retry-After", response.headers)

    def test_browser_request_gets_html_error_page(self) -> None:
        """Browsers navigating to a share page must not see raw JSON when throttled."""
        url = f"/s/{create_public_share(self.owner, self.root_dir).token}/"
        accept = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
        for _ in range(3):
            response = self.client.get(url, headers={"Accept": accept})
        self.assertEqual(response.status_code, 429)
        self.assertTrue(response.headers["Content-Type"].startswith("text/html"))
        self.assertIn(b"Rate limit reached", response.content)
        # Custom title and a "Try again" action link instead of the default one.
        self.assertIn(b"Too many requests", response.content)
        self.assertIn(b"Try again", response.content)

    def test_api_request_gets_json_error_page(self) -> None:
        url = self._detail_url(create_public_share(self.owner, self.root_dir))
        for _ in range(3):
            response = self.client.get(url, headers={"Accept": "application/json"})
        self.assertEqual(response.status_code, 429)
        self.assertTrue(response.headers["Content-Type"].startswith("application/json"))
        self.assertIn(b"TooManyRequests", response.content)

    @override_settings(POLYFILE_SHARE_RATE_LIMIT_PER_MINUTE=0)
    def test_disabled_when_limit_is_zero(self) -> None:
        url = self._detail_url(create_public_share(self.owner, self.root_dir))
        for _ in range(3):
            self.assertEqual(self.client.get(url).status_code, 200)

    def test_non_get_methods_are_not_limited(self) -> None:
        url = self._detail_url(create_public_share(self.owner, self.root_dir))
        for _ in range(3):
            self.client.get(url)  # exhaust the budget
        response = self.client.post(url)
        self.assertNotEqual(response.status_code, 429)

    def test_unrelated_paths_not_limited(self) -> None:
        url = self._detail_url(create_public_share(self.owner, self.root_dir))
        for _ in range(3):
            self.client.get(url)  # exhaust the budget
        # Outside the throttled surface; must still reach the view, not be blocked.
        self.assertNotEqual(self.client.get("/files/").status_code, 429)

    def test_authenticated_share_routes_are_not_throttled(self) -> None:
        """Name-based scope must not leak to authenticated /api/shares/ endpoints."""
        url = self._detail_url(create_public_share(self.owner, self.root_dir))
        for _ in range(3):
            self.client.get(url)  # exhaust the budget
        response = self.client.get("/api/shares/")
        self.assertNotEqual(response.status_code, 429)

    def test_previews_and_archive_status_are_not_counted(self) -> None:
        """Thumbnails and archive status polling bypass the budget; it must stay enforced otherwise."""
        share = create_public_share(self.owner, self.root_dir)
        for path in (
            f"/s/preview/{share.token}/{uuid.uuid4()}/thumb/x/y/",
            f"/s/archive/{share.token}/{uuid.uuid4()}/status/x/y/",
        ):
            # A budget of 2 would be exhausted immediately if these were counted.
            for _ in range(5):
                self.assertNotEqual(self.client.get(path).status_code, 429)
        # Control: the counted surface still throttles this IP after all that traffic.
        detail_url = self._detail_url(share)
        self.assertEqual(self.client.get(detail_url).status_code, 200)
        self.assertEqual(self.client.get(detail_url).status_code, 200)
        self.assertEqual(self.client.get(detail_url).status_code, 429)

    def test_other_ips_get_their_own_budget(self) -> None:
        url = self._detail_url(create_public_share(self.owner, self.root_dir))
        for _ in range(3):
            self.client.get(url)  # exhaust the budget of the setUp IP
        with mock.patch(
            "polyfile.apps.share.middleware.get_client_ip_address",
            return_value=str(uuid.uuid4()),
        ):
            self.assertEqual(self.client.get(url).status_code, 200)


class ShareDownloadRangeTests(ShareBaseTest):
    """Range support in ``serve_file`` reaches the public share download path."""

    def test_range_request_answers_206(self) -> None:
        share = SharedNodeFactory(owner=self.owner, root_fs_node=self.root_dir)

        response = self.client.get(
            share_download_url(share.token, self.child_file.id),
            HTTP_RANGE="bytes=1-2",
        )

        self.assertEqual(response.status_code, 206)
        self.assertEqual(response.headers["Content-Range"], "bytes 1-2/5")
        body = b"".join(response.streaming_content)
        response.close()
        self.assertEqual(body, b"el")


class ShareTokenTtlTests(TestCase):
    """``POLYFILE_SHARE_TOKEN_TTL`` drives the lifetime of signed share URLs.

    The token TTL is embedded in the URL's ``time_offset`` segment, so the
    generated expiry can be read back without touching the database.
    """

    @staticmethod
    def _download_expiry(url: str) -> datetime:
        # /s/download/<token>/<node>/<time_offset>/<signature>
        return offset_to_time(urlsplit(url).path.split("/")[5])

    @staticmethod
    def _preview_expiry(url: str) -> datetime:
        # /s/preview/<token>/<node>/<variant>/<time_offset>/<signature>
        return offset_to_time(urlsplit(url).path.split("/")[6])

    # ``time_to_offset`` truncates the expiry to whole minutes, so the decoded
    # value can lag the true expiry by up to 60s.
    def test_download_url_uses_default_one_hour_ttl(self) -> None:
        url = share_download_url("share-token", "node-id")

        self.assertAlmostEqual(
            (self._download_expiry(url) - now()).total_seconds(), 3600, delta=60,
        )

    def test_download_url_uses_configured_ttl(self) -> None:
        with self.settings(POLYFILE_SHARE_TOKEN_TTL=timedelta(hours=24)):
            url = share_download_url("share-token", "node-id")

        self.assertAlmostEqual(
            (self._download_expiry(url) - now()).total_seconds(), 86400, delta=60,
        )

    def test_preview_url_uses_configured_ttl(self) -> None:
        with self.settings(POLYFILE_SHARE_TOKEN_TTL=timedelta(minutes=30)):
            url = share_preview_url("share-token", "node-id", "thumb")

        self.assertAlmostEqual(
            (self._preview_expiry(url) - now()).total_seconds(), 1800, delta=60,
        )


class ShareDownloadAuditTests(ShareBaseTest):
    """``ShareDownload`` records one fetch-session start, not every Range request.

    A media player streams a file with dozens of Range requests; the audit
    trail would otherwise be flooded. Only the first request of a session is
    logged: no ``Range`` header or ``bytes=0-``.
    """

    def setUp(self) -> None:
        super().setUp()
        self.share = SharedNodeFactory(owner=self.owner, root_fs_node=self.root_dir)
        # Archive delivery reads the backend lazily, so the root override
        # stays in effect for the whole test.
        self.enterContext(
            self.settings(ARCHIVE_ROOT=os.path.join(self.temp_dir.name, "archives")),
        )

    def download_records(self) -> int:
        return ShareDownload.objects.filter(share=self.share).count()

    def _archive_url(self, job: FsNodeArchiveJob) -> str:
        return share_archive_url(
            "share-archive-file",
            self.share.token,
            self.root_dir.pk,
            job.pk,
        )

    def _ready_archive_job(self) -> FsNodeArchiveJob:
        job = FsNodeArchiveJobFactory(
            requested_by=self.owner,
            root_node_uuid=self.root_dir.pk,
            root_node_name=self.root_dir.name,
            status=FsNodeArchiveJob.Status.READY,
            archive_key="archive.zip",
        )
        get_archive_backend().save_stream("archive.zip", BytesIO(b"PK\x03\x04"))
        return job

    def test_plain_download_logs_one_record(self) -> None:
        response = self.client.get(share_download_url(self.share.token, self.child_file.id))
        response.close()

        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.download_records(), 1)

    def test_first_range_chunk_logs_one_record(self) -> None:
        response = self.client.get(
            share_download_url(self.share.token, self.child_file.id),
            HTTP_RANGE="bytes=0-",
        )
        response.close()

        self.assertEqual(response.status_code, 206)
        self.assertEqual(self.download_records(), 1)

    def test_mid_stream_range_logs_nothing(self) -> None:
        response = self.client.get(
            share_download_url(self.share.token, self.child_file.id),
            HTTP_RANGE="bytes=2-",
        )
        response.close()

        self.assertEqual(response.status_code, 206)
        self.assertEqual(self.download_records(), 0)

    def test_archive_download_without_range_logs_one_record(self) -> None:
        job = self._ready_archive_job()

        response = self.client.get(self._archive_url(job))
        response.close()

        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.download_records(), 1)

    def test_archive_first_range_chunk_logs_one_record(self) -> None:
        job = self._ready_archive_job()

        response = self.client.get(self._archive_url(job), HTTP_RANGE="bytes=0-")
        response.close()

        self.assertEqual(self.download_records(), 1)

    def test_archive_mid_stream_range_logs_nothing(self) -> None:
        job = self._ready_archive_job()

        response = self.client.get(self._archive_url(job), HTTP_RANGE="bytes=2-")
        response.close()

        self.assertEqual(self.download_records(), 0)
