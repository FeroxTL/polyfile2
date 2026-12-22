"""Tests for the preview generation/cache service and the purge command."""

import os
import tempfile
import time
import uuid
from datetime import timedelta
from io import BytesIO, StringIO
from pathlib import Path
from unittest import mock

from django.core.management import call_command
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
from polyfile.apps.storage.models import FsNode
from polyfile.contrib.backends.file_system_backend.backend import FileSystemBackend
from polyfile.contrib.backends.utils import get_storage_path


def jpeg_bytes(width: int = 2000, height: int = 1500, color: str = "red") -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (width, height), color).save(buffer, "JPEG")
    return buffer.getvalue()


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

    def test_thumb_is_downscaled_webp(self) -> None:
        node = self._make_file(content=jpeg_bytes(2000, 1500), md5="a" * 32)

        path = preview_service.get_preview(node, "thumb")

        self.assertIsNotNone(path)
        with Image.open(path) as img:
            self.assertEqual(img.format, "WEBP")
            self.assertLessEqual(max(img.size), 256)

    def test_medium_keeps_aspect_ratio(self) -> None:
        node = self._make_file(content=jpeg_bytes(4000, 1000), md5="b" * 32)

        path = preview_service.get_preview(node, "medium")

        with Image.open(path) as img:
            self.assertEqual(img.size, (1920, 480))

    def test_small_image_is_not_upscaled(self) -> None:
        node = self._make_file(content=jpeg_bytes(100, 80), md5="c" * 32)

        path = preview_service.get_preview(node, "thumb")

        with Image.open(path) as img:
            self.assertEqual(img.size, (100, 80))

    def test_cache_hit_does_not_regenerate(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="d" * 32)
        first = preview_service.get_preview(node, "thumb")

        with mock.patch.object(preview_service, "_generate", wraps=preview_service._generate) as generate:
            second = preview_service.get_preview(node, "thumb")

        self.assertEqual(first, second)
        generate.assert_not_called()

    def test_cache_hit_bumps_mtime(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="e" * 32)
        path = preview_service.get_preview(node, "thumb")
        old_mtime = path.stat().st_mtime
        os.utime(path, (old_mtime - 1000, old_mtime - 1000))

        preview_service.get_preview(node, "thumb")

        self.assertGreater(path.stat().st_mtime, old_mtime - 1000)

    def test_content_key_prefers_md5(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="f" * 32)
        self.assertEqual(preview_service.content_key(node), "f" * 32)
        self.assertEqual(
            preview_service.preview_path(node, "thumb"),
            self.preview_dir / "thumb" / f"{'f' * 32}.webp",
        )

    def test_content_key_falls_back_to_node_and_timestamp(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="")
        key = preview_service.content_key(node)
        self.assertTrue(key.startswith(f"{node.pk}_"))

    def test_replaced_content_gets_new_key(self) -> None:
        node = self._make_file(content=jpeg_bytes(2000, 1500, "red"), md5="1" * 32)
        preview_service.get_preview(node, "thumb")
        node.md5 = "2" * 32
        node.save(update_fields=["md5"])

        path = preview_service.get_preview(node, "thumb")

        self.assertEqual(path.name, f"{'2' * 32}.webp")
        self.assertTrue((self.preview_dir / "thumb" / f"{'1' * 32}.webp").exists())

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

        path = preview_service.get_preview(node, "thumb")

        with Image.open(path) as img:
            self.assertEqual(img.mode, "RGBA")

    def test_variants_include_all_sizes(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        self.assertEqual(
            preview_service.preview_variants_for(node),
            ("thumb", "small", "medium", "large"),
        )

    def test_busy_key_lock_raises_not_ready_without_waiting(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        path = preview_service.preview_path(node, "thumb")
        path.parent.mkdir(parents=True, exist_ok=True)
        lock_path = path.with_name(path.name + ".lock")
        lock_path.write_text("busy")

        with (
            mock.patch.object(preview_service, "_generate") as generate,
            mock.patch.object(preview_service.time, "sleep") as sleep,
            self.assertRaises(preview_service.PreviewNotReady),
        ):
            preview_service.get_preview(node, "thumb")

        generate.assert_not_called()
        sleep.assert_not_called()

    def test_stale_key_lock_is_replaced(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        path = preview_service.preview_path(node, "thumb")
        path.parent.mkdir(parents=True, exist_ok=True)
        lock_path = path.with_name(path.name + ".lock")
        lock_path.write_text("stale")
        old = time.time() - preview_service.LOCK_STALE_SECONDS - 10
        os.utime(lock_path, (old, old))

        result = preview_service.get_preview(node, "thumb")

        self.assertIsNotNone(result)
        self.assertFalse(lock_path.exists())

    def test_generation_slots_bound_concurrency(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        slots_dir = self.preview_dir / preview_service.SLOTS_DIR_NAME
        slots_dir.mkdir(parents=True)
        slot = slots_dir / "slot-0.lock"
        slot.write_text("busy")

        with override_settings(POLYFILE_PREVIEW_MAX_CONCURRENT=1):
            with self.assertRaises(preview_service.PreviewNotReady):
                preview_service.get_preview(node, "thumb")
            key_lock = preview_service.preview_path(node, "thumb")
            self.assertFalse(key_lock.with_name(key_lock.name + ".lock").exists())
            slot.unlink()
            result = preview_service.get_preview(node, "thumb")

        self.assertIsNotNone(result)

    def test_slot_is_held_during_generation_and_released(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        slots_dir = self.preview_dir / preview_service.SLOTS_DIR_NAME
        seen: list[list[str]] = []
        original = preview_service._generate

        def generate(fs_node, variant, dest):
            seen.append(sorted(entry.name for entry in slots_dir.iterdir()))
            return original(fs_node, variant, dest)

        with override_settings(POLYFILE_PREVIEW_MAX_CONCURRENT=1), \
                mock.patch.object(preview_service, "_generate", side_effect=generate):
            result = preview_service.get_preview(node, "thumb")

        self.assertIsNotNone(result)
        self.assertEqual(seen, [["slot-0.lock"]])
        self.assertFalse((slots_dir / "slot-0.lock").exists())

    def test_zero_concurrency_limit_disables_slots(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        slots_dir = self.preview_dir / preview_service.SLOTS_DIR_NAME
        slots_dir.mkdir(parents=True)
        (slots_dir / "slot-0.lock").write_text("busy")

        with override_settings(POLYFILE_PREVIEW_MAX_CONCURRENT=0):
            result = preview_service.get_preview(node, "thumb")

        self.assertIsNotNone(result)

    def test_stale_slot_is_replaced(self) -> None:
        node = self._make_file(content=jpeg_bytes(), md5="a" * 32)
        slots_dir = self.preview_dir / preview_service.SLOTS_DIR_NAME
        slots_dir.mkdir(parents=True)
        slot = slots_dir / "slot-0.lock"
        slot.write_text("stale")
        old = time.time() - preview_service.LOCK_STALE_SECONDS - 10
        os.utime(slot, (old, old))

        with override_settings(POLYFILE_PREVIEW_MAX_CONCURRENT=1):
            result = preview_service.get_preview(node, "thumb")

        self.assertIsNotNone(result)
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

        def fake_extract(ffmpeg, fs_node, offset, frame_path) -> bool:
            frame_path.write_bytes(frame)
            return True

        with mock.patch.object(preview_service.shutil, "which", return_value="/usr/bin/ffmpeg"), \
                mock.patch.object(preview_service, "_extract_frame", side_effect=fake_extract), \
                mock.patch.object(preview_service, "_probe_offset_seconds", return_value=5.0):
            path = preview_service.get_preview(self.node, "thumb")

        self.assertIsNotNone(path)
        with Image.open(path) as img:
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
    """Tests for purge_expired_previews (TTL sweep, LRU cap, stray files)."""

    def setUp(self) -> None:
        self.preview_dir = Path(self.enterContext(tempfile.TemporaryDirectory())) / "previews"
        override = override_settings(POLYFILE_PREVIEW_DIR=str(self.preview_dir))
        override.enable()
        self.addCleanup(override.disable)
        (self.preview_dir / "thumb").mkdir(parents=True)

    def _add(self, name: str, size: int = 100, age: timedelta = timedelta(0)) -> Path:
        path = self.preview_dir / "thumb" / name
        path.write_bytes(b"x" * size)
        mtime = (timezone.now() - age).timestamp()
        os.utime(path, (mtime, mtime))
        return path

    def test_nothing_to_purge(self) -> None:
        stats = preview_service.purge_expired_previews()
        self.assertEqual(stats.ttl_removed, 0)
        self.assertEqual(stats.lru_removed, 0)
        self.assertEqual(stats.bytes_freed, 0)

    def test_expired_entries_are_removed(self) -> None:
        expired = self._add("old.webp", size=100, age=timedelta(days=11))
        fresh = self._add("new.webp", size=200, age=timedelta(days=1))

        stats = preview_service.purge_expired_previews()

        self.assertEqual(stats.ttl_removed, 1)
        self.assertEqual(stats.bytes_freed, 100)
        self.assertFalse(expired.exists())
        self.assertTrue(fresh.exists())

    def test_custom_ttl(self) -> None:
        self._add("one-day-old.webp", age=timedelta(days=1))

        stats = preview_service.purge_expired_previews(ttl=timedelta(hours=12))

        self.assertEqual(stats.ttl_removed, 1)

    def test_lru_cap_evicts_oldest_first(self) -> None:
        oldest = self._add("oldest.webp", size=100, age=timedelta(hours=3))
        middle = self._add("middle.webp", size=100, age=timedelta(hours=2))
        newest = self._add("newest.webp", size=100, age=timedelta(hours=1))

        stats = preview_service.purge_expired_previews(max_bytes=250)

        self.assertEqual(stats.lru_removed, 1)
        self.assertFalse(oldest.exists())
        self.assertTrue(middle.exists())
        self.assertTrue(newest.exists())

    def test_lru_cap_zero_disables_eviction(self) -> None:
        self._add("a.webp", size=5000)
        stats = preview_service.purge_expired_previews(max_bytes=0)
        self.assertEqual(stats.lru_removed, 0)

    def test_stray_part_files_are_cleaned(self) -> None:
        stale = self._add("dead.webp.part", age=timedelta(hours=2))
        active = self._add("live.webp.part", age=timedelta(minutes=1))

        stats = preview_service.purge_expired_previews()

        self.assertEqual(stats.stray_removed, 1)
        self.assertFalse(stale.exists())
        self.assertTrue(active.exists())

    def test_dry_run_reports_without_deleting(self) -> None:
        expired = self._add("old.webp", size=100, age=timedelta(days=30))

        stats = preview_service.purge_expired_previews(dry_run=True)

        self.assertEqual(stats.ttl_removed, 1)
        self.assertEqual(stats.bytes_freed, 100)
        self.assertTrue(expired.exists())

    def test_command_output(self) -> None:
        self._add("old.webp", size=100, age=timedelta(days=30))
        out = StringIO()
        call_command("purge_expired_previews", stdout=out)
        self.assertIn("Removed 1 expired preview(s)", out.getvalue())
        self.assertFalse((self.preview_dir / "thumb" / "old.webp").exists())

    def test_command_dry_run(self) -> None:
        path = self._add("old.webp", size=100, age=timedelta(days=30))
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
