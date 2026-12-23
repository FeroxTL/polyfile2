"""Tests for the local preview storage backend."""

import os
import tempfile
from io import BytesIO
from pathlib import Path

from django.test import SimpleTestCase, override_settings

from polyfile.apps.storage.preview_backends import LocalPreviewBackend, PreviewStream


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
        self.assertEqual(list((self.preview_dir / "small").iterdir()), [self.preview_dir / "small" / f"{'b' * 32}.webp"])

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
