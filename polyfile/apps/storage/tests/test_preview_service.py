"""Tests for the preview generation/cache service and the purge command."""

import os
import tempfile
import time
import uuid
from datetime import timedelta
from io import BytesIO, StringIO
from pathlib import Path
from typing import BinaryIO
from unittest import mock

from django.core.exceptions import ImproperlyConfigured
from django.core.management import call_command
from django.db import DatabaseError
from django.test import TestCase, override_settings
from django.utils import timezone
from PIL import Image

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage import preview_service
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
    use_storage,
)
from polyfile.apps.storage.handler import fs_storages
from polyfile.apps.storage.models import (
    FsNode,
    PreviewEntry,
    PreviewGenerationLease,
)
from polyfile.apps.storage.preview_backends import (
    LocalPreviewBackend,
    PreviewBackend,
    PreviewRedirect,
    PreviewResource,
    PreviewStream,
    backend_identifier,
    resolve_preview_backend_class,
)
from polyfile.contrib.backends.file_system_backend.backend import FileSystemBackend
from polyfile.contrib.backends.utils import get_storage_path


def jpeg_bytes(width: int = 2000, height: int = 1500, color: str = "red") -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (width, height), color).save(buffer, "JPEG")
    return buffer.getvalue()


class FakePreviewBackend(PreviewBackend):
    """In-memory backend proving the service does not depend on local disk."""

    name = "fake"

    def __init__(self, url_prefix: str | None = None) -> None:
        self.objects: dict[str, bytes] = {}
        self.url_prefix = url_prefix

    def get(self, name: str) -> PreviewResource | None:
        data = self.objects.get(name)
        if data is None:
            return None
        if self.url_prefix is not None:
            return PreviewRedirect(f"{self.url_prefix}/{name}")
        return PreviewStream(BytesIO(data))

    def save(self, name: str, content: BinaryIO) -> int:
        data = content.read()
        self.objects[name] = data
        return len(data)

    def delete(self, name: str) -> None:
        self.objects.pop(name, None)

    def exists(self, name: str) -> bool:
        return name in self.objects

    def size(self, name: str) -> int:
        return len(self.objects[name])


FAKE_BACKEND_ID = f"{FakePreviewBackend.__module__}.{FakePreviewBackend.__qualname__}"


class PreviewServiceTests(TestCase):
    """Unit tests for generation, caching and content keys."""

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.files_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.files_dir.cleanup)
        self.preview_dir = Path(self.temp_dir.name) / "previews"

        self.storage = self.enterContext(
            use_storage(self.files_dir.name, backend=get_storage_path(FileSystemBackend)),
        )

        self.user = UserFactory()
        self.root = FsNodeDirectoryFactory(name="root", owner=self.user)

        # preview_root() reads the setting lazily, so patch it per test.
        override = override_settings(POLYFILE_PREVIEW_DIR=str(self.preview_dir))
        override.enable()
        self.addCleanup(override.disable)

    def _make_file(
        self,
        name: str = "photo.jpg",
        content: bytes = b"",
        mime_type: str = "image/jpeg",
        md5: str = "",
    ) -> FsNode:
        key = f"{uuid.uuid4()}-{name}"
        fs_storages[self.storage].save(key, BytesIO(content))
        return FsNodeFileFactory(
            name=name,
            owner=self.user,
            parent=self.root,
            object_key=key,
            size=len(content),
            mime_type=mime_type,
            md5=md5,
        )

    def _preview_file(self, key: str, variant: str = "thumb") -> Path:
        return self.preview_dir / variant / f"{key}.webp"

    def _open_preview(
        self, fs_node: FsNode, variant: str = "thumb",
    ) -> BinaryIO:
        resource = preview_service.get_preview(fs_node, variant)
        self.assertIsInstance(resource, PreviewStream)
        return resource.stream

    def test_thumb_is_downscaled_webp(self) -> None:
        node = self._make_file(content=jpeg_bytes(2000, 1500), md5="a" * 32)

        stream = self._open_preview(node, "thumb")

        with stream, Image.open(stream) as img:
            self.assertEqual(img.format, "WEBP")
            self.assertLessEqual(max(img.size), 256)

    def test_medium_keeps_aspect_ratio(self) -> None:
        node = self._make_file(content=jpeg_bytes(4000, 1000), md5="b" * 32)

        stream = self._open_preview(node, "medium")

        with stream, Image.open(stream) as img:
            self.assertEqual(img.size, (1920, 480))

    def test_small_image_is_not_upscaled(self) -> None:
        node = self._make_file(content=jpeg_bytes(100, 80), md5="c" * 32)

        stream = self._open_preview(node, "thumb")

        with stream, Image.open(stream) as img:
            self.assertEqual(img.size, (100, 80))

    def test_cache_hit_does_not_regenerate(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="d" * 32)
        with self._open_preview(node, "thumb"):
            pass

        with mock.patch.object(preview_service, "_generate", wraps=preview_service._generate) as generate:
            stream = self._open_preview(node, "thumb")
            with stream:
                self.assertTrue(stream.read().startswith(b"RIFF"))

        generate.assert_not_called()

    def test_cache_hit_updates_last_accessed_at(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="e" * 32)
        with self._open_preview(node, "thumb"):
            pass
        old = timezone.now() - timedelta(hours=1)
        PreviewEntry.objects.filter(content_key="e" * 32, variant="thumb").update(
            last_accessed_at=old,
        )

        with self._open_preview(node, "thumb"):
            pass

        entry = PreviewEntry.objects.get(content_key="e" * 32, variant="thumb")
        self.assertGreater(entry.last_accessed_at, old)

    def test_cache_hit_touch_is_throttled(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="e" * 32)
        with self._open_preview(node, "thumb"):
            pass
        entry = PreviewEntry.objects.get(content_key="e" * 32, variant="thumb")
        stamp = entry.last_accessed_at

        with self._open_preview(node, "thumb"):
            pass

        entry.refresh_from_db()
        self.assertEqual(entry.last_accessed_at, stamp)

    def test_content_key_prefers_md5(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="f" * 32)
        self.assertEqual(preview_service.content_key(node), "f" * 32)
        self.assertEqual(
            preview_service.get_preview_backend().object_name("f" * 32, "thumb"),
            f"thumb/{'f' * 32}.webp",
        )

    def test_content_key_falls_back_to_node_and_timestamp(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="")
        key = preview_service.content_key(node)
        self.assertTrue(key.startswith(f"{node.pk}_"))

    def test_replaced_content_gets_new_key(self) -> None:
        node = self._make_file(content=jpeg_bytes(2000, 1500, "red"), md5="1" * 32)
        with self._open_preview(node, "thumb"):
            pass
        node.md5 = "2" * 32
        node.save(update_fields=["md5"])

        with self._open_preview(node, "thumb"):
            pass

        self.assertTrue(self._preview_file("1" * 32).is_file())
        self.assertTrue(self._preview_file("2" * 32).is_file())
        self.assertEqual(
            set(PreviewEntry.objects.values_list("content_key", flat=True)),
            {"1" * 32, "2" * 32},
        )

    def test_non_image_is_not_previewable(self) -> None:
        node = self._make_file(name="notes.txt", content=b"hello", mime_type="text/plain")
        self.assertFalse(preview_service.is_previewable(node))
        self.assertIsNone(preview_service.get_preview(node, "thumb"))
        self.assertEqual(preview_service.preview_variants_for(node), ())

    def test_directory_is_not_previewable(self) -> None:
        self.assertFalse(preview_service.is_previewable(self.root))

    def test_unknown_variant_returns_none(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        self.assertIsNone(preview_service.get_preview(node, "huge"))

    def test_disabled_master_switch_returns_none(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        with override_settings(POLYFILE_PREVIEW_ENABLED=False):
            self.assertIsNone(preview_service.get_preview(node, "thumb"))
        self.assertFalse((self.preview_dir / "thumb").exists())

    def test_corrupt_image_fails_soft(self) -> None:
        node = self._make_file(content=b"not an image", mime_type="image/jpeg")
        self.assertIsNone(preview_service.get_preview(node, "thumb"))
        self.assertFalse(list(self.preview_dir.glob("thumb/*")))
        self.assertFalse(PreviewEntry.objects.exists())

    def test_oversized_source_is_skipped(self) -> None:
        node = self._make_file(content=jpeg_bytes(100, 100), md5="a" * 32)
        node.size = preview_service.MAX_SOURCE_BYTES + 1
        self.assertIsNone(preview_service.get_preview(node, "thumb"))

    def test_decompression_bomb_is_caught(self) -> None:
        node = self._make_file(content=jpeg_bytes(100, 100), md5="a" * 32)
        with mock.patch.object(preview_service.Image, "MAX_IMAGE_PIXELS", 10):
            self.assertIsNone(preview_service.get_preview(node, "thumb"))

    def test_transparent_png_keeps_alpha(self) -> None:
        buffer = BytesIO()
        Image.new("RGBA", (500, 500), (255, 0, 0, 128)).save(buffer, "PNG")
        node = self._make_file(name="icon.png", content=buffer.getvalue(), mime_type="image/png")

        stream = self._open_preview(node, "thumb")

        with stream, Image.open(stream) as img:
            self.assertEqual(img.mode, "RGBA")

    def test_variants_include_all_sizes(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        self.assertEqual(
            preview_service.preview_variants_for(node),
            ("thumb", "small", "medium", "large"),
        )

    def test_legacy_file_is_indexed_on_cache_hit(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="9" * 32)
        path = self._preview_file("9" * 32)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"legacy")

        with mock.patch.object(preview_service, "_generate") as generate:
            stream = self._open_preview(node, "thumb")
            with stream:
                self.assertEqual(stream.read(), b"legacy")

        generate.assert_not_called()
        entry = PreviewEntry.objects.get(content_key="9" * 32, variant="thumb")
        self.assertEqual(entry.size, 6)
        self.assertEqual(entry.backend, "local")

    def test_missing_object_with_index_entry_regenerates(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="8" * 32)
        PreviewEntry.objects.create(
            content_key="8" * 32,
            variant="thumb",
            size=999,
            backend="local",
        )

        stream = self._open_preview(node, "thumb")

        with stream:
            self.assertTrue(stream.read().startswith(b"RIFF"))
        entry = PreviewEntry.objects.get(content_key="8" * 32, variant="thumb")
        self.assertEqual(entry.size, self._preview_file("8" * 32).stat().st_size)
        self.assertNotEqual(entry.size, 999)

    def test_service_uses_preview_backend(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="7" * 32)
        fake = FakePreviewBackend()
        name = fake.object_name("7" * 32, "thumb")

        with mock.patch.object(preview_service, "get_preview_backend", return_value=fake):
            stream = self._open_preview(node, "thumb")
            with stream:
                data = stream.read()
            self.assertEqual(fake.objects[name], data)
            self.assertFalse(self._preview_file("7" * 32).exists())
            entry = PreviewEntry.objects.get(content_key="7" * 32, variant="thumb")
            self.assertEqual(entry.backend, FAKE_BACKEND_ID)
            self.assertEqual(entry.size, len(data))

            PreviewEntry.objects.filter(pk=entry.pk).update(
                last_accessed_at=timezone.now() - timedelta(days=30),
            )
            stats = preview_service.purge_expired_previews()

        self.assertEqual(stats.ttl_removed, 1)
        self.assertNotIn(name, fake.objects)
        self.assertFalse(PreviewEntry.objects.filter(pk=entry.pk).exists())

    def test_backend_get_can_return_redirect(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="6" * 32)
        fake = FakePreviewBackend(url_prefix="https://preview.test")

        with mock.patch.object(preview_service, "get_preview_backend", return_value=fake):
            resource = preview_service.get_preview(node, "thumb")

        self.assertIsInstance(resource, PreviewRedirect)
        self.assertEqual(resource.url, f"https://preview.test/thumb/{'6' * 32}.webp")

    def test_busy_lease_raises_not_ready_without_waiting(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        PreviewGenerationLease.objects.create(
            content_key="a" * 32,
            variant="thumb",
            token=uuid.uuid4(),
            expires_at=timezone.now() + timedelta(minutes=5),
        )

        with (
            mock.patch.object(preview_service, "_generate") as generate,
            mock.patch.object(preview_service.time, "sleep") as sleep,
            self.assertRaises(preview_service.PreviewNotReady),
        ):
            preview_service.get_preview(node, "thumb")

        generate.assert_not_called()
        sleep.assert_not_called()

    def test_stale_lease_is_taken_over_and_released(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        PreviewGenerationLease.objects.create(
            content_key="a" * 32,
            variant="thumb",
            token=uuid.uuid4(),
            expires_at=timezone.now() - timedelta(seconds=1),
        )

        stream = self._open_preview(node, "thumb")
        stream.close()

        self.assertFalse(PreviewGenerationLease.objects.exists())

    def test_release_lease_ignores_foreign_token(self) -> None:
        token = uuid.uuid4()
        PreviewGenerationLease.objects.create(
            content_key="a" * 32,
            variant="thumb",
            token=token,
            expires_at=timezone.now() + timedelta(minutes=5),
        )

        preview_service._release_lease("a" * 32, "thumb", str(uuid.uuid4()))
        self.assertTrue(PreviewGenerationLease.objects.filter(token=token).exists())

        preview_service._release_lease("a" * 32, "thumb", str(token))
        self.assertFalse(PreviewGenerationLease.objects.exists())

    def test_lease_failure_fails_open(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)

        with (
            mock.patch.object(
                PreviewGenerationLease.objects,
                "create",
                side_effect=DatabaseError("locked"),
            ),
            self.assertLogs(preview_service.logger, level="WARNING") as logs,
        ):
            stream = self._open_preview(node, "thumb")
            with stream:
                self.assertTrue(stream.read().startswith(b"RIFF"))

        self.assertIn("Preview lease unavailable", "\n".join(logs.output))
        self.assertFalse(PreviewGenerationLease.objects.exists())

    def test_external_backend_resolution_and_identifier(self) -> None:
        self.assertEqual(backend_identifier(LocalPreviewBackend()), "local")
        self.assertEqual(backend_identifier(FakePreviewBackend()), FAKE_BACKEND_ID)
        self.assertIs(resolve_preview_backend_class(FAKE_BACKEND_ID), FakePreviewBackend)
        with override_settings(POLYFILE_PREVIEW_BACKEND=FAKE_BACKEND_ID):
            self.assertIsInstance(
                preview_service.get_preview_backend(),
                FakePreviewBackend,
            )

    def test_unknown_or_invalid_backend_is_rejected(self) -> None:
        for identifier in ("missing", "no.such.Backend", "builtins.dict"):
            with (
                self.subTest(identifier=identifier),
                self.assertRaises(ImproperlyConfigured),
            ):
                resolve_preview_backend_class(identifier)

    def test_generation_slots_bound_concurrency(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        slots_dir = self.preview_dir / preview_service.SLOTS_DIR_NAME
        slots_dir.mkdir(parents=True)
        slot = slots_dir / "slot-0.lock"
        slot.write_text("busy")

        with override_settings(POLYFILE_PREVIEW_MAX_CONCURRENT=1):
            with self.assertRaises(preview_service.PreviewNotReady):
                preview_service.get_preview(node, "thumb")
            self.assertFalse(PreviewGenerationLease.objects.exists())
            slot.unlink()
            stream = self._open_preview(node, "thumb")
            stream.close()

    def test_slot_is_held_during_generation_and_released(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        slots_dir = self.preview_dir / preview_service.SLOTS_DIR_NAME
        seen: list[list[str]] = []
        original = preview_service._generate

        def generate(fs_node: FsNode, variant: str, dest: Path) -> bool:
            seen.append(sorted(entry.name for entry in slots_dir.iterdir()))
            return original(fs_node, variant, dest)

        with override_settings(POLYFILE_PREVIEW_MAX_CONCURRENT=1), \
                mock.patch.object(preview_service, "_generate", side_effect=generate):
            stream = self._open_preview(node, "thumb")
            stream.close()

        self.assertEqual(seen, [["slot-0.lock"]])
        self.assertFalse((slots_dir / "slot-0.lock").exists())

    def test_zero_concurrency_limit_disables_slots(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        slots_dir = self.preview_dir / preview_service.SLOTS_DIR_NAME
        slots_dir.mkdir(parents=True)
        (slots_dir / "slot-0.lock").write_text("busy")

        with override_settings(POLYFILE_PREVIEW_MAX_CONCURRENT=0):
            stream = self._open_preview(node, "thumb")
            stream.close()

    def test_stale_slot_is_replaced(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        slots_dir = self.preview_dir / preview_service.SLOTS_DIR_NAME
        slots_dir.mkdir(parents=True)
        slot = slots_dir / "slot-0.lock"
        slot.write_text("stale")
        old = time.time() - preview_service.LOCK_STALE_SECONDS - 10
        os.utime(slot, (old, old))

        with override_settings(POLYFILE_PREVIEW_MAX_CONCURRENT=1):
            stream = self._open_preview(node, "thumb")
            stream.close()

        self.assertFalse(slot.exists())


class VideoPreviewTests(TestCase):
    """Video pipeline wiring with a stubbed ffmpeg."""

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.files_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.files_dir.cleanup)
        self.preview_dir = Path(self.temp_dir.name) / "previews"
        # Fake ffmpeg/ffprobe binaries: only their existence is checked.
        self.ffmpeg = Path(self.temp_dir.name) / "ffmpeg.exe"
        self.ffmpeg.write_bytes(b"")
        (Path(self.temp_dir.name) / "ffprobe.exe").write_bytes(b"")

        self.storage = self.enterContext(
            use_storage(self.files_dir.name, backend=get_storage_path(FileSystemBackend)),
        )

        self.user = UserFactory()
        fs_storages[self.storage].save("clip.mp4", BytesIO(b"fake video bytes"))
        self.node = FsNodeFileFactory(
            name="clip.mp4",
            owner=self.user,
            object_key="clip.mp4",
            size=17,
            mime_type="video/mp4",
            md5="v" * 32,
        )

        override = override_settings(
            POLYFILE_PREVIEW_DIR=str(self.preview_dir),
            POLYFILE_PREVIEW_VIDEO_ENABLED=True,
        )
        override.enable()
        self.addCleanup(override.disable)

    def test_video_disabled_by_default(self) -> None:
        with override_settings(POLYFILE_PREVIEW_VIDEO_ENABLED=False):
            self.assertFalse(preview_service.is_previewable(self.node))
            self.assertIsNone(preview_service.get_preview(self.node, "thumb"))

    def test_ffmpeg_not_found_fails_soft(self) -> None:
        with mock.patch.object(preview_service.shutil, "which", return_value=None):
            self.assertFalse(preview_service.is_previewable(self.node))
            self.assertIsNone(preview_service.get_preview(self.node, "thumb"))

    def test_video_preview_uses_extracted_frame(self) -> None:
        frame = jpeg_bytes(1200, 800, "blue")

        def fake_extract(
            ffmpeg: str, fs_node: FsNode, offset: float, frame_path: Path,
        ) -> bool:
            frame_path.write_bytes(frame)
            return True

        with mock.patch.object(preview_service.shutil, "which", return_value="/usr/bin/ffmpeg"), \
                mock.patch.object(preview_service, "_extract_frame", side_effect=fake_extract), \
                mock.patch.object(preview_service, "_probe_offset_seconds", return_value=5.0):
            resource = preview_service.get_preview(self.node, "thumb")

        self.assertIsInstance(resource, PreviewStream)
        with resource.stream, Image.open(resource.stream) as img:
            self.assertEqual(img.format, "WEBP")
            self.assertLessEqual(max(img.size), 256)

    def test_video_generation_failure_returns_none(self) -> None:
        with mock.patch.object(preview_service.shutil, "which", return_value="/usr/bin/ffmpeg"), \
                mock.patch.object(preview_service, "_extract_frame", return_value=False):
            self.assertIsNone(preview_service.get_preview(self.node, "thumb"))

    def test_probe_offset_uses_ten_percent_of_duration(self) -> None:
        result = mock.Mock(stdout=b"100.0\n")
        with mock.patch.object(preview_service.subprocess, "run", return_value=result):
            offset = preview_service._probe_offset_seconds(self.ffmpeg, self.node)
        self.assertEqual(offset, 10.0)

    def test_probe_offset_is_capped_at_thirty_seconds(self) -> None:
        result = mock.Mock(stdout=b"600.0\n")
        with mock.patch.object(preview_service.subprocess, "run", return_value=result):
            offset = preview_service._probe_offset_seconds(self.ffmpeg, self.node)
        self.assertEqual(offset, 30.0)

    def test_probe_offset_falls_back_to_one_second(self) -> None:
        with mock.patch.object(preview_service.subprocess, "run", side_effect=OSError):
            offset = preview_service._probe_offset_seconds(self.ffmpeg, self.node)
        self.assertEqual(offset, 1.0)

    def test_probe_offset_without_ffprobe_falls_back(self) -> None:
        (Path(self.temp_dir.name) / "ffprobe.exe").unlink()
        offset = preview_service._probe_offset_seconds(self.ffmpeg, self.node)
        self.assertEqual(offset, 1.0)


@override_settings(POLYFILE_PREVIEW_TTL=timedelta(days=10), POLYFILE_PREVIEW_CACHE_MAX_BYTES=0)
class PurgePreviewsTests(TestCase):
    """Tests for purge_expired_previews (TTL/LRU via index, stray files)."""

    def setUp(self) -> None:
        self.preview_dir = Path(self.enterContext(tempfile.TemporaryDirectory())) / "previews"
        override = override_settings(POLYFILE_PREVIEW_DIR=str(self.preview_dir))
        override.enable()
        self.addCleanup(override.disable)
        (self.preview_dir / "thumb").mkdir(parents=True)

    def _raw_file(
        self,
        name: str,
        size: int = 100,
        age: timedelta = timedelta(0),
        variant: str = "thumb",
    ) -> Path:
        path = self.preview_dir / variant / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x" * size)
        mtime = (timezone.now() - age).timestamp()
        os.utime(path, (mtime, mtime))
        return path

    def _add(
        self,
        key: str,
        size: int = 100,
        age: timedelta = timedelta(0),
        variant: str = "thumb",
    ) -> Path:
        """Create an indexed preview (file + PreviewEntry row)."""
        path = self._raw_file(f"{key}.webp", size=size, age=age, variant=variant)
        PreviewEntry.objects.create(
            content_key=key,
            variant=variant,
            size=size,
            backend="local",
            last_accessed_at=timezone.now() - age,
        )
        return path

    def test_nothing_to_purge(self) -> None:
        stats = preview_service.purge_expired_previews()
        self.assertEqual(stats.ttl_removed, 0)
        self.assertEqual(stats.lru_removed, 0)
        self.assertEqual(stats.bytes_freed, 0)

    def test_expired_entries_are_removed(self) -> None:
        expired = self._add("old", size=100, age=timedelta(days=11))
        fresh = self._add("new", size=200, age=timedelta(days=1))

        stats = preview_service.purge_expired_previews()

        self.assertEqual(stats.ttl_removed, 1)
        self.assertEqual(stats.bytes_freed, 100)
        self.assertFalse(expired.exists())
        self.assertTrue(fresh.exists())
        self.assertEqual(
            list(PreviewEntry.objects.values_list("content_key", flat=True)),
            ["new"],
        )

    def test_custom_ttl(self) -> None:
        self._add("one-day-old", age=timedelta(days=1))

        stats = preview_service.purge_expired_previews(ttl=timedelta(hours=12))

        self.assertEqual(stats.ttl_removed, 1)

    def test_lru_cap_evicts_oldest_first(self) -> None:
        oldest = self._add("oldest", size=100, age=timedelta(hours=3))
        middle = self._add("middle", size=100, age=timedelta(hours=2))
        newest = self._add("newest", size=100, age=timedelta(hours=1))

        stats = preview_service.purge_expired_previews(max_bytes=250)

        self.assertEqual(stats.lru_removed, 1)
        self.assertFalse(oldest.exists())
        self.assertTrue(middle.exists())
        self.assertTrue(newest.exists())
        self.assertEqual(PreviewEntry.objects.count(), 2)

    def test_lru_cap_zero_disables_eviction(self) -> None:
        self._add("a", size=5000)
        stats = preview_service.purge_expired_previews(max_bytes=0)
        self.assertEqual(stats.lru_removed, 0)

    def test_stray_part_files_are_cleaned(self) -> None:
        stale = self._raw_file("dead.webp.part", age=timedelta(hours=2))
        active = self._raw_file("live.webp.part", age=timedelta(minutes=1))

        stats = preview_service.purge_expired_previews()

        self.assertEqual(stats.stray_removed, 1)
        self.assertFalse(stale.exists())
        self.assertTrue(active.exists())

    def test_unindexed_preview_files_are_removed_as_stray(self) -> None:
        orphan = self._raw_file("orphan.webp", size=100, age=timedelta(hours=2))
        fresh = self._raw_file("fresh.webp", size=100, age=timedelta(minutes=1))

        stats = preview_service.purge_expired_previews()

        self.assertEqual(stats.stray_removed, 1)
        self.assertEqual(stats.bytes_freed, 100)
        self.assertFalse(orphan.exists())
        self.assertTrue(fresh.exists())

    def test_dry_run_reports_without_deleting(self) -> None:
        expired = self._add("old", size=100, age=timedelta(days=30))

        stats = preview_service.purge_expired_previews(dry_run=True)

        self.assertEqual(stats.ttl_removed, 1)
        self.assertEqual(stats.bytes_freed, 100)
        self.assertTrue(expired.exists())
        self.assertTrue(PreviewEntry.objects.filter(content_key="old").exists())

    def test_dry_run_keeps_stray_files(self) -> None:
        orphan = self._raw_file("orphan.webp", size=100, age=timedelta(hours=2))

        stats = preview_service.purge_expired_previews(dry_run=True)

        self.assertEqual(stats.stray_removed, 1)
        self.assertTrue(orphan.exists())

    def test_command_output(self) -> None:
        self._add("old", size=100, age=timedelta(days=30))
        out = StringIO()
        call_command("purge_expired_previews", stdout=out)
        self.assertIn("Removed 1 expired preview(s)", out.getvalue())
        self.assertFalse((self.preview_dir / "thumb" / "old.webp").exists())
        self.assertFalse(PreviewEntry.objects.exists())

    def test_command_dry_run(self) -> None:
        path = self._add("old", size=100, age=timedelta(days=30))
        out = StringIO()
        call_command("purge_expired_previews", "--dry-run", stdout=out)
        self.assertIn("[dry-run]", out.getvalue())
        self.assertTrue(path.exists())

    def test_slots_directory_is_ignored(self) -> None:
        slots_dir = self.preview_dir / preview_service.SLOTS_DIR_NAME
        slots_dir.mkdir()
        slot = slots_dir / "slot-0.lock"
        slot.write_bytes(b"x")
        mtime = (timezone.now() - timedelta(days=30)).timestamp()
        os.utime(slot, (mtime, mtime))

        stats = preview_service.purge_expired_previews()

        self.assertEqual(stats.stray_removed, 0)
        self.assertTrue(slot.exists())
