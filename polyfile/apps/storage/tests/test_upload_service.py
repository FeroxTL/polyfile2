"""Tests for storage upload internals.

Object keys must be unique per physical object so the deletion worker cannot
remove an object that now belongs to a different node. A failed replacement
must leave the stored file intact, and a metadata write that cannot persist
must not orphan the freshly written object.
"""

import tempfile
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from django.test import RequestFactory, TestCase
from django.utils.timezone import now

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
    use_storage,
)
from polyfile.apps.storage.handler import fs_storages
from polyfile.apps.storage.models import FsNode, PendingObjectDeletion
from polyfile.apps.storage.upload_service import _build_object_key, save_upload


class BuildObjectKeyTests(TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.storage = self.enterContext(
            use_storage(self.temp_dir, "%Y/%m/%d"),
        )

        self.user = UserFactory()
        self.root = FsNodeDirectoryFactory(
            name="root",
            owner=self.user,
        )

    def _create_file(self, name: str, parent: FsNode | None = None) -> FsNode:
        return FsNodeFileFactory(
            name=name,
            object_key="",
            owner=self.user,
            parent=parent or self.root,
        )

    def test_key_contains_date_prefix_uuid_and_name(self) -> None:
        node = self._create_file("report.txt")

        key = _build_object_key(node, suffix="abcdef012345")

        self.assertEqual(
            key,
            f"{datetime.now().strftime('%Y/%m/%d')}/{node.pk}-abcdef012345-report.txt",
        )

    def test_same_name_in_different_directories_gets_distinct_keys(self) -> None:
        other_dir = FsNodeDirectoryFactory(
            name="other",
            owner=self.user,
            parent=self.root,
        )
        first = self._create_file("report.txt")
        second = self._create_file("report.txt", parent=other_dir)

        self.assertNotEqual(_build_object_key(first), _build_object_key(second))

    def test_delete_and_reupload_gets_a_new_key(self) -> None:
        # The old node is tombstoned (its physical object is queued for
        # deletion); the re-uploaded file must live under a different key so
        # the pending deletion cannot remove it.
        original = self._create_file("setup.exe")
        original_key = _build_object_key(original)
        FsNode.objects.filter(pk=original.pk).update(deleted_at=now())

        reuploaded = self._create_file("setup.exe")

        self.assertNotEqual(original_key, _build_object_key(reuploaded))

    def test_rename_keeps_the_stored_object_key(self) -> None:
        # The key is built once at upload time and stored on the node;
        # renaming the node must not invalidate the physical object.
        node = self._create_file("old-name.txt")
        node.object_key = _build_object_key(node)

        node.name = "new-name.txt"
        node.save(update_fields=["name"])

        self.assertTrue(node.object_key.endswith("-old-name.txt"))

    def test_key_without_upload_to(self) -> None:
        self.enterContext(use_storage(self.temp_dir, ""))
        node = self._create_file("flat.txt")

        key = _build_object_key(node, suffix="facefeed00")

        self.assertEqual(key, f"{node.pk}-facefeed00-flat.txt")


class SaveUploadReplacementTests(TestCase):
    """A failed replacement must not damage the currently stored file."""

    OLD_KEY = "2026/01/01/old-report.txt"

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.storage = self.enterContext(
            use_storage(self.temp_dir, "%Y/%m/%d"),
        )

        self.user = UserFactory()
        self.node = FsNodeFileFactory(
            name="report.txt",
            object_key=self.OLD_KEY,
            size=3,
            md5="old-md5",
            mime_type="text/plain",
            owner=self.user,
        )
        self.backend = fs_storages[self.storage]

    def test_failed_save_keeps_the_old_object_and_metadata(self) -> None:
        request = RequestFactory().post(
            "/",
            data=b"replacement content",
            content_type="application/octet-stream",
        )

        with (
            patch.object(self.backend, "save", side_effect=OSError("disk full")),
            self.assertRaises(OSError),
        ):
            save_upload(self.node, request)

        self.node.refresh_from_db()
        self.assertEqual(self.node.object_key, self.OLD_KEY)
        self.assertEqual(self.node.size, 3)
        self.assertEqual(self.node.md5, "old-md5")
        self.assertEqual(self.node.mime_type, "text/plain")
        self.assertFalse(PendingObjectDeletion.objects.exists())

    def test_successful_replacement_queues_only_the_old_object(self) -> None:
        request = RequestFactory().post(
            "/",
            data=b"replacement content",
            content_type="application/octet-stream",
        )

        save_upload(self.node, request)

        self.node.refresh_from_db()
        self.assertNotEqual(self.node.object_key, self.OLD_KEY)
        self.assertEqual(self.node.size, len(b"replacement content"))
        pending = PendingObjectDeletion.objects.get(
            storage_key=self.storage,
        )
        self.assertEqual(pending.object_key, self.OLD_KEY)
        self.assertEqual(pending.node_uuid, self.node.pk)


class SaveUploadMetadataFailureTests(TestCase):
    """A failed metadata persist rolls the node back, removes the object
    written under the new key and refunds the bytes already charged."""

    OLD_KEY = "2026/01/01/old-report.txt"

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.enterContext(use_storage(self.temp_dir, "%Y/%m/%d"))

        self.user = UserFactory()
        self.node = FsNodeFileFactory(
            name="report.txt",
            object_key=self.OLD_KEY,
            size=3,
            md5="old-md5",
            mime_type="text/plain",
            owner=self.user,
        )
        old_path = Path(self.temp_dir.name, self.OLD_KEY)
        old_path.parent.mkdir(parents=True, exist_ok=True)
        old_path.write_bytes(b"old content")

    def test_failed_persist_rolls_back_and_removes_the_written_object(self) -> None:
        request = RequestFactory().post(
            "/",
            data=b"replacement content",
            content_type="application/octet-stream",
        )

        with (
            patch.object(
                self.node,
                "save",
                side_effect=OSError("database connection lost"),
            ),
            self.assertRaises(OSError),
        ):
            save_upload(self.node, request)

        # The transaction rolled back: the node still points at the replaced
        # object and no outbox entry was committed for it. If metadata had
        # committed while the outbox write failed (no atomic block), the node
        # would sit on the new key instead.
        self.node.refresh_from_db()
        self.assertEqual(self.node.object_key, self.OLD_KEY)
        self.assertEqual(self.node.size, 3)
        self.assertFalse(PendingObjectDeletion.objects.exists())

        # The replaced content is untouched and the object written under the
        # new key was compensated-deleted rather than left as an orphan.
        stored_files = sorted(
            path.relative_to(self.temp_dir.name).as_posix()
            for path in Path(self.temp_dir.name).rglob("*")
            if path.is_file()
        )
        self.assertEqual(stored_files, [self.OLD_KEY])

    def test_failed_persist_refunds_consumed_bytes(self) -> None:
        body = b"replacement content"
        growth = len(body) - 3  # the node is seeded at size=3 in setUp
        request = RequestFactory().post(
            "/",
            data=body,
            content_type="application/octet-stream",
        )

        with (
            patch(
                "polyfile.apps.storage.upload_service.quota_services.consume_bytes"
            ) as consume,
            patch(
                "polyfile.apps.storage.upload_service.quota_services.release_bytes"
            ) as release,
            patch.object(
                self.node,
                "save",
                side_effect=OSError("database connection lost"),
            ),
            self.assertRaises(OSError),
        ):
            save_upload(self.node, request)

        consume.assert_called_once_with(self.user, growth)
        release.assert_called_once_with(self.user, growth)
