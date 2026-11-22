"""Tests for `GET /api/v1/fs-node/<uuid>/preview/<variant>/`."""

import tempfile
import uuid
from io import BytesIO
from pathlib import Path

from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils.timezone import now
from PIL import Image

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
)
from polyfile.apps.storage.handler import fs_storages
from polyfile.apps.storage.models import FsNode, FsStorage
from polyfile.contrib.backends.file_system_backend.backend import FileSystemBackend
from polyfile.contrib.backends.utils import get_storage_path


def jpeg_bytes(width: int = 800, height: int = 600) -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (width, height), "green").save(buffer, "JPEG")
    return buffer.getvalue()


class FsNodePreviewApiTests(TestCase):
    """Pin the contract of the authenticated preview endpoint."""

    def setUp(self) -> None:
        self.files_dir = self.enterContext(tempfile.TemporaryDirectory())
        self.preview_dir = Path(self.enterContext(tempfile.TemporaryDirectory())) / "previews"

        self.storage = FsStorage.objects.create(
            name="Local disk",
            backend=get_storage_path(FileSystemBackend),
            options={"location": self.files_dir, "upload_to": ""},
        )
        fs_storages.clear()
        self.addCleanup(fs_storages.clear)

        self.user = UserFactory(storage=self.storage)
        self.other_user = UserFactory(storage=self.storage)
        self.client.force_login(self.user)

        self.root = FsNodeDirectoryFactory(name="root", owner=self.user, storage=self.storage)
        self.image_node = self._make_file(
            name="photo.jpg",
            content=jpeg_bytes(),
            mime_type="image/jpeg",
            md5="a" * 32,
        )
        self.text_node = self._make_file(
            name="notes.txt",
            content=b"hello",
            mime_type="text/plain",
            md5="b" * 32,
        )

        override = override_settings(POLYFILE_PREVIEW_DIR=str(self.preview_dir))
        override.enable()
        self.addCleanup(override.disable)

    def _make_file(self, name: str, content: bytes, mime_type: str, md5: str) -> FsNode:
        key = f"{uuid.uuid4()}-{name}"
        fs_storages[self.storage.pk].save(key, BytesIO(content))
        return FsNodeFileFactory(
            name=name,
            owner=self.user,
            storage=self.storage,
            parent=self.root,
            object_key=key,
            size=len(content),
            mime_type=mime_type,
            md5=md5,
        )

    @staticmethod
    def _url(node_id, variant: str = "thumb") -> str:
        return reverse("fs_node_preview", kwargs={"node_id": node_id, "variant": variant})

    def test_anonymous_is_unauthorized(self) -> None:
        self.client.logout()
        response = self.client.get(self._url(self.image_node.pk))
        self.assertEqual(response.status_code, 401)

    def test_owner_gets_webp_preview(self) -> None:
        response = self.client.get(self._url(self.image_node.pk))

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "image/webp")
        self.assertEqual(response["ETag"], f'"{"a" * 32}"')
        self.assertIn("max-age=86400", response["Cache-Control"])
        body = b"".join(response.streaming_content)
        self.assertEqual(body[:4], b"RIFF")
        self.assertEqual(body[8:12], b"WEBP")
        response.close()

    def test_preview_is_cached_on_disk(self) -> None:
        response = self.client.get(self._url(self.image_node.pk))
        response.close()
        self.assertTrue((self.preview_dir / "thumb" / f"{'a' * 32}.webp").is_file())

    def test_etag_match_returns_not_modified(self) -> None:
        first = self.client.get(self._url(self.image_node.pk))
        first.close()
        response = self.client.get(
            self._url(self.image_node.pk),
            HTTP_IF_NONE_MATCH=first["ETag"],
        )
        self.assertEqual(response.status_code, 304)

    def test_foreign_node_is_not_found(self) -> None:
        self.client.force_login(self.other_user)
        response = self.client.get(self._url(self.image_node.pk))
        self.assertEqual(response.status_code, 404)

    def test_unknown_variant_is_not_found(self) -> None:
        self.assertEqual(self.client.get(self._url(self.image_node.pk, "huge")).status_code, 404)

    def test_unknown_node_is_not_found(self) -> None:
        self.assertEqual(self.client.get(self._url(uuid.uuid4())).status_code, 404)

    def test_non_image_node_is_not_found(self) -> None:
        self.assertEqual(self.client.get(self._url(self.text_node.pk)).status_code, 404)

    def test_corrupt_image_is_not_found(self) -> None:
        node = self._make_file(
            name="broken.jpg", content=b"junk", mime_type="image/jpeg", md5="c" * 32,
        )
        self.assertEqual(self.client.get(self._url(node.pk)).status_code, 404)

    def test_disabled_master_switch_returns_not_found(self) -> None:
        with override_settings(POLYFILE_PREVIEW_ENABLED=False):
            response = self.client.get(self._url(self.image_node.pk))
        self.assertEqual(response.status_code, 404)
        self.assertFalse((self.preview_dir / "thumb").exists())

    def test_trashed_node_is_not_found(self) -> None:
        self.image_node.trashed_at = now()
        self.image_node.save(update_fields=["trashed_at"])
        self.assertEqual(self.client.get(self._url(self.image_node.pk)).status_code, 404)

    def test_listing_includes_preview_urls_for_images_only(self) -> None:
        response = self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.root.pk}),
        )
        self.assertEqual(response.status_code, 200)
        children = {child["name"]: child for child in response.json()["children"]}

        image_urls = children["photo.jpg"]["preview_urls"]
        self.assertEqual(
            image_urls["thumb"],
            reverse("fs_node_preview", kwargs={
                "node_id": self.image_node.pk,
                "variant": "thumb",
            }),
        )
        self.assertEqual(set(image_urls), {"thumb", "small", "medium", "large"})
        self.assertEqual(children["notes.txt"]["preview_urls"], {})
        self.assertEqual(response.json()["current"]["preview_urls"], {})
