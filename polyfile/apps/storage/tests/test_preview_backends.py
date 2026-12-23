"""Tests for the preview storage backends."""

import os
import sys
import tempfile
from datetime import timedelta
from io import BytesIO
from pathlib import Path
from unittest import mock

from botocore.exceptions import ClientError
from django.core.exceptions import ImproperlyConfigured
from django.test import SimpleTestCase, override_settings

from polyfile.apps.storage.preview_backends import (
    LocalPreviewBackend,
    PreviewBackendError,
    PreviewRedirect,
    PreviewStream,
    resolve_preview_backend_class,
)
from polyfile.apps.storage.preview_backends.s3 import S3PreviewBackend


def s3_error(code: str = "404", status: int = 404) -> ClientError:
    return ClientError(
        {"Error": {"Code": code}, "ResponseMetadata": {"HTTPStatusCode": status}},
        "HeadObject",
    )


class LocalPreviewBackendTests(SimpleTestCase):
    def setUp(self) -> None:
        self.preview_dir = Path(self.enterContext(tempfile.TemporaryDirectory())) / "previews"
        override = override_settings(POLYFILE_PREVIEW_DIR=str(self.preview_dir))
        override.enable()
        self.addCleanup(override.disable)
        self.backend = LocalPreviewBackend()

    def test_object_name_layout(self) -> None:
        self.assertEqual(
            self.backend.object_name("a" * 32, "thumb"),
            f"thumb/{'a' * 32}.webp",
        )

    def test_save_get_exists_size_delete(self) -> None:
        name = self.backend.object_name("a" * 32, "thumb")

        size = self.backend.save(name, BytesIO(b"webp-bytes"))

        self.assertEqual(size, 10)
        self.assertTrue(self.backend.exists(name))
        self.assertEqual(self.backend.size(name), 10)
        resource = self.backend.get(name)
        self.assertIsInstance(resource, PreviewStream)
        with resource.stream:
            self.assertEqual(resource.stream.read(), b"webp-bytes")

        self.backend.delete(name)

        self.assertFalse(self.backend.exists(name))
        self.assertIsNone(self.backend.get(name))
        self.backend.delete(name)  # deleting a missing object is a no-op

    def test_save_replaces_existing_object(self) -> None:
        name = self.backend.object_name("b" * 32, "small")
        self.backend.save(name, BytesIO(b"first"))
        self.backend.save(name, BytesIO(b"second"))

        resource = self.backend.get(name)
        self.assertIsInstance(resource, PreviewStream)
        with resource.stream:
            self.assertEqual(resource.stream.read(), b"second")
        self.assertEqual(
            list((self.preview_dir / "small").iterdir()), [self.preview_dir / "small" / f"{'b' * 32}.webp"])

    def test_path_traversal_is_rejected(self) -> None:
        for bad_name in ("../escape.webp", "/abs.webp", "thumb/../../escape.webp"):
            with self.subTest(name=bad_name):
                with self.assertRaises(ValueError):
                    self.backend.get(bad_name)
                with self.assertRaises(ValueError):
                    self.backend.save(bad_name, BytesIO(b"x"))
                with self.assertRaises(ValueError):
                    self.backend.delete(bad_name)

    def _file(self, relative: str, size: int = 10, age_seconds: float = 0) -> Path:
        path = self.preview_dir / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x" * size)
        mtime = 1_000_000 - age_seconds
        os.utime(path, (mtime, mtime))
        return path

    def test_remove_stray_files_respects_index_and_grace(self) -> None:
        indexed = self._file("thumb/keep.webp", size=1, age_seconds=7200)
        orphan = self._file("thumb/orphan.webp", size=2, age_seconds=7200)
        fresh = self._file("thumb/fresh.webp", size=4, age_seconds=60)
        stale_part = self._file("thumb/dead.webp.part", size=8, age_seconds=7200)
        active_part = self._file("thumb/live.webp.part", size=16, age_seconds=60)
        stale_lock = self._file("thumb/dead.webp.lock", size=32, age_seconds=7200)
        other_dir = self._file("other/ignored.webp", size=64, age_seconds=7200)

        removed, freed = self.backend.remove_stray_files(
            variants={"thumb"},
            indexed_names={"thumb/keep.webp"},
            cutoff=1_000_000 - 3600,
        )

        self.assertEqual(removed, 3)
        self.assertEqual(freed, 2 + 8 + 32)
        self.assertTrue(indexed.exists())
        self.assertFalse(orphan.exists())
        self.assertTrue(fresh.exists())
        self.assertFalse(stale_part.exists())
        self.assertTrue(active_part.exists())
        self.assertFalse(stale_lock.exists())
        self.assertTrue(other_dir.exists())

    def test_remove_stray_files_dry_run_keeps_files(self) -> None:
        orphan = self._file("thumb/orphan.webp", size=2, age_seconds=7200)

        removed, freed = self.backend.remove_stray_files(
            variants={"thumb"},
            indexed_names=set(),
            cutoff=1_000_000 - 3600,
            dry_run=True,
        )

        self.assertEqual((removed, freed), (1, 2))
        self.assertTrue(orphan.exists())


class S3PreviewBackendTests(SimpleTestCase):
    def setUp(self) -> None:
        override = override_settings(
            POLYFILE_PREVIEW_S3_BUCKET="bucket",
            POLYFILE_PREVIEW_S3_PREFIX="/previews/",
            POLYFILE_PREVIEW_S3_ADDRESSING_STYLE="auto",
            POLYFILE_PREVIEW_S3_REDIRECT=False,
            POLYFILE_PREVIEW_S3_URL_TTL=timedelta(hours=1),
        )
        override.enable()
        self.addCleanup(override.disable)
        self.client = mock.Mock()
        patcher = mock.patch(
            "polyfile.apps.storage.preview_backends.s3._get_s3_client",
            return_value=self.client,
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        self.backend = S3PreviewBackend()
        self.name = self.backend.object_name("a" * 32, "thumb")

    def test_object_name_uses_normalized_prefix(self) -> None:
        self.assertEqual(self.name, f"previews/thumb/{'a' * 32}.webp")
        with override_settings(POLYFILE_PREVIEW_S3_PREFIX=""):
            backend = S3PreviewBackend()
            self.assertEqual(
                backend.object_name("a" * 32, "thumb"),
                f"thumb/{'a' * 32}.webp",
            )

    def test_missing_bucket_is_rejected(self) -> None:
        with (
            override_settings(POLYFILE_PREVIEW_S3_BUCKET=""),
            self.assertRaises(ImproperlyConfigured),
        ):
            S3PreviewBackend()

    def test_invalid_addressing_style_is_rejected(self) -> None:
        with (
            override_settings(POLYFILE_PREVIEW_S3_ADDRESSING_STYLE="invalid"),
            self.assertRaises(ImproperlyConfigured),
        ):
            S3PreviewBackend()

    def test_save_puts_webp_object(self) -> None:
        size = self.backend.save(self.name, BytesIO(b"webp-bytes"))

        self.assertEqual(size, 10)
        self.client.put_object.assert_called_once_with(
            Bucket="bucket",
            Key=self.name,
            Body=b"webp-bytes",
            ContentType="image/webp",
        )

    def test_save_failure_raises_backend_error(self) -> None:
        self.client.put_object.side_effect = s3_error("InternalError", 500)

        with self.assertRaises(PreviewBackendError):
            self.backend.save(self.name, BytesIO(b"webp"))

    def test_get_streams_object(self) -> None:
        self.client.get_object.return_value = {"Body": BytesIO(b"webp-bytes")}

        resource = self.backend.get(self.name)

        self.assertIsInstance(resource, PreviewStream)
        with resource.stream:
            self.assertEqual(resource.stream.read(), b"webp-bytes")
        self.client.get_object.assert_called_once_with(Bucket="bucket", Key=self.name)

    def test_get_missing_object_returns_none(self) -> None:
        self.client.get_object.side_effect = s3_error("NoSuchKey", 404)

        self.assertIsNone(self.backend.get(self.name))

    def test_get_failed_object_logs_and_returns_none(self) -> None:
        self.client.get_object.side_effect = s3_error("InternalError", 500)

        with self.assertLogs("polyfile.apps.storage.preview_backends.s3", level="WARNING"):
            self.assertIsNone(self.backend.get(self.name))

    def test_get_returns_presigned_redirect_when_enabled(self) -> None:
        self.client.generate_presigned_url.return_value = "https://signed.example/x"
        with override_settings(POLYFILE_PREVIEW_S3_REDIRECT=True):
            resource = self.backend.get(self.name)

        self.assertIsInstance(resource, PreviewRedirect)
        self.assertEqual(resource.url, "https://signed.example/x")
        self.client.generate_presigned_url.assert_called_once_with(
            "get_object",
            Params={"Bucket": "bucket", "Key": self.name},
            ExpiresIn=3600,
        )

    def test_delete_is_idempotent_and_wraps_errors(self) -> None:
        self.backend.delete(self.name)
        self.client.delete_object.assert_called_once_with(Bucket="bucket", Key=self.name)

        self.client.delete_object.side_effect = s3_error("AccessDenied", 403)
        with self.assertRaises(PreviewBackendError):
            self.backend.delete(self.name)

    def test_exists_and_size(self) -> None:
        self.client.head_object.return_value = {"ContentLength": 42}

        self.assertTrue(self.backend.exists(self.name))
        self.assertEqual(self.backend.size(self.name), 42)

        self.client.head_object.side_effect = s3_error("404", 404)
        self.assertFalse(self.backend.exists(self.name))
        with self.assertRaises(FileNotFoundError):
            self.backend.size(self.name)

    def test_exists_and_size_wrap_non_404_errors(self) -> None:
        self.client.head_object.side_effect = s3_error("InternalError", 500)

        with self.assertLogs("polyfile.apps.storage.preview_backends.s3", level="WARNING"):
            self.assertFalse(self.backend.exists(self.name))
        with self.assertRaises(PreviewBackendError):
            self.backend.size(self.name)


class PreviewBackendRegistryTests(SimpleTestCase):
    def test_local_resolution_does_not_import_s3_module(self) -> None:
        s3_module = "polyfile.apps.storage.preview_backends.s3"
        with mock.patch.dict(sys.modules):
            sys.modules.pop(s3_module, None)
            self.assertIs(resolve_preview_backend_class("local"), LocalPreviewBackend)
            self.assertNotIn(s3_module, sys.modules)
