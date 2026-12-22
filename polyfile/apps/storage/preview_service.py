"""Lazy generation and local caching of FsNode preview images.

Previews are derived, ephemeral data. They live in a local cache directory
(``POLYFILE_PREVIEW_DIR``) — never in user storage backends — keyed by a
content fingerprint (``FsNode.md5`` with a node/timestamp fallback), so
renames and moves keep URLs stable while replacements invalidate implicitly.
Stale entries are removed by the ``purge_expired_previews`` command.
"""
import datetime
import logging
import os
import shutil
import subprocess
import tempfile
import time
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path, PurePosixPath

from django.conf import settings
from django.utils import timezone
from PIL import Image, ImageOps, UnidentifiedImageError

from polyfile.apps.storage.models import FsNode

logger = logging.getLogger(__name__)

# Variant name -> longest edge in pixels.
PREVIEW_VARIANTS: dict[str, int] = {
    "thumb": 256,
    "small": 960,
    "medium": 1920,
    "large": 3840,
}

# Skip sources that are too large to decode safely.
MAX_SOURCE_BYTES = 50 * 1024 * 1024

# Decompression bomb guard: Pillow raises ``DecompressionBombError`` at twice
# this many pixels.
Image.MAX_IMAGE_PIXELS = 100_000_000

WEBP_QUALITY = 85

# Single-flight generation: per-preview lock file (``O_EXCL``); a second
# request returns ``PreviewNotReady`` immediately instead of polling.
LOCK_STALE_SECONDS = 600.0

# Host-local concurrency cap uses numbered slot lock files in this directory.
SLOTS_DIR_NAME = ".slots"

# Retry-After (seconds) sent when generation is busy.
PREVIEW_RETRY_AFTER_SECONDS = 2

# Leftover ``*.part``/``*.lock`` files from crashed generations are deleted
# once older than this.
PART_FILE_GRACE = timedelta(hours=1)

FFMPEG_TIMEOUT_SECONDS = 60


class PreviewNotReady(Exception):
    """Preview generation is busy; the client should retry later."""


def preview_root() -> Path:
    """Local directory that holds the preview cache."""
    return Path(settings.POLYFILE_PREVIEW_DIR)


def content_key(fs_node: FsNode) -> str:
    """Content fingerprint used as the cache key (and ETag)."""
    if fs_node.md5:
        return fs_node.md5
    return f"{fs_node.pk}_{int(fs_node.modified_at.timestamp())}"


def preview_path(fs_node: FsNode, variant: str) -> Path:
    """Cache file for one node/variant pair."""
    return preview_root() / variant / f"{content_key(fs_node)}.webp"


def is_previewable(fs_node: FsNode) -> bool:
    """Whether any preview variant can be produced for this node."""
    if fs_node.is_directory or not fs_node.file:
        return False
    mime_type = fs_node.mime_type or ""
    if mime_type.startswith("image/"):
        return True
    if mime_type.startswith("video/"):
        return (
            settings.POLYFILE_PREVIEW_VIDEO_ENABLED
            and shutil.which(settings.POLYFILE_PREVIEW_VIDEO_FFMPEG_PATH) is not None
        )
    return False


def preview_variants_for(fs_node: FsNode) -> tuple[str, ...]:
    """Variants that apply to this node (all of them, or none)."""
    if not is_previewable(fs_node):
        return ()
    return tuple(PREVIEW_VARIANTS)


def get_preview(fs_node: FsNode, variant: str) -> Path | None:
    """Return the cached preview file, generating it lazily on first request.

    Returns ``None`` when previews are disabled, the variant is unknown, the
    node is not previewable, or generation failed. Raises ``PreviewNotReady``
    when another request holds the key lock or all generation slots are busy.
    """
    if variant not in PREVIEW_VARIANTS:
        return None
    if not settings.POLYFILE_PREVIEW_ENABLED:
        return None
    if not is_previewable(fs_node):
        return None

    path = preview_path(fs_node, variant)
    if path.is_file():
        # Cache hit: bump mtime, which doubles as the last-used marker for
        # TTL/LRU cleanup (atime is unreliable, especially on Windows).
        _touch(path)
        return path
    return _generate_with_lock(fs_node, variant, path)


def _touch(path: Path) -> None:
    try:
        os.utime(path, None)
    except OSError:
        logger.debug("Could not touch preview file %s", path)


def _try_acquire(lock_path: Path) -> bool:
    try:
        fd = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError:
        return False
    except OSError:
        return False
    os.close(fd)
    return True


def _lock_is_stale(lock_path: Path) -> bool:
    try:
        age = time.time() - lock_path.stat().st_mtime
    except OSError:
        return False
    return age > LOCK_STALE_SECONDS


def _acquire_slot() -> Path | None:
    """Acquire a host-local generation slot; ``None`` means no limit."""
    limit = settings.POLYFILE_PREVIEW_MAX_CONCURRENT
    if limit <= 0:
        return None
    slots_dir = preview_root() / SLOTS_DIR_NAME
    slots_dir.mkdir(parents=True, exist_ok=True)
    for index in range(limit):
        slot = slots_dir / f"slot-{index}.lock"
        if _try_acquire(slot):
            return slot
        if _lock_is_stale(slot):
            slot.unlink(missing_ok=True)
            if _try_acquire(slot):
                return slot
    raise PreviewNotReady("All preview generation slots are busy.")


def _generate_with_lock(fs_node: FsNode, variant: str, path: Path) -> Path | None:
    """Generate ``path`` once, even under concurrent requests."""
    path.parent.mkdir(parents=True, exist_ok=True)
    lock_path = path.with_name(path.name + ".lock")
    if not _try_acquire(lock_path):
        if _lock_is_stale(lock_path):
            lock_path.unlink(missing_ok=True)
            acquired = _try_acquire(lock_path)
        else:
            acquired = False
        if not acquired:
            if path.is_file():
                # Another process just finished generating it.
                _touch(path)
                return path
            raise PreviewNotReady("Preview is being generated.")

    slot = None
    try:
        slot = _acquire_slot()
        if path.is_file():
            _touch(path)
            return path
        partial = path.with_name(path.name + ".part")
        try:
            if not _generate(fs_node, variant, partial):
                partial.unlink(missing_ok=True)
                return None
            os.replace(partial, path)
        except BaseException:
            partial.unlink(missing_ok=True)
            raise
    finally:
        if slot is not None:
            slot.unlink(missing_ok=True)
        lock_path.unlink(missing_ok=True)
    return path


def _generate(fs_node: FsNode, variant: str, dest: Path) -> bool:
    edge = PREVIEW_VARIANTS[variant]
    mime_type = fs_node.mime_type or ""
    if mime_type.startswith("image/"):
        if fs_node.size > MAX_SOURCE_BYTES:
            logger.info("Skipping preview for oversized source %s (%s bytes)", fs_node.pk, fs_node.size)
            return False
        try:
            source = fs_node.file.open("rb")
        except OSError:
            return False
        with source:
            return _resize_image(source, dest, edge)
    if mime_type.startswith("video/"):
        return _generate_video(fs_node, dest, edge)
    return False


def _resize_image(source, dest: Path, edge: int) -> bool:
    """Decode ``source``, downscale to ``edge`` and save as WebP."""
    try:
        with Image.open(source) as img:
            img = ImageOps.exif_transpose(img)
            img.thumbnail((edge, edge), Image.Resampling.LANCZOS)
            if img.mode not in ("RGB", "RGBA"):
                has_alpha = "A" in img.getbands() or "transparency" in img.info
                img = img.convert("RGBA" if has_alpha else "RGB")
            dest.parent.mkdir(parents=True, exist_ok=True)
            img.save(dest, "WEBP", quality=WEBP_QUALITY)
        return True
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError) as exc:
        logger.info("Preview generation failed for %s: %s", dest.name, exc)
        return False


def _generate_video(fs_node: FsNode, dest: Path, edge: int) -> bool:
    """Extract a frame with ffmpeg and run it through the image pipeline."""
    if not settings.POLYFILE_PREVIEW_VIDEO_ENABLED:
        return False
    ffmpeg = shutil.which(settings.POLYFILE_PREVIEW_VIDEO_FFMPEG_PATH)
    if ffmpeg is None:
        logger.info("Video previews enabled but ffmpeg binary not found")
        return False

    offset = _probe_offset_seconds(Path(ffmpeg), fs_node)
    with tempfile.TemporaryDirectory(prefix="polyfile-preview-") as tmp_dir:
        frame = Path(tmp_dir) / "frame.jpg"
        # Very short clips may have no frame at the requested offset.
        if not _extract_frame(ffmpeg, fs_node, offset, frame) and not _extract_frame(
            ffmpeg, fs_node, 0.0, frame,
        ):
            return False
        return _resize_image(frame, dest, edge)


def _probe_offset_seconds(ffmpeg: Path, fs_node: FsNode) -> float:
    """Seek target: 10% of the duration, or 1s when the duration is unknown."""
    ffprobe = ffmpeg.with_name("ffprobe" + ffmpeg.suffix)
    if not ffprobe.is_file():
        return 1.0
    source_path = _local_source_path(fs_node)
    if source_path is None:
        return 1.0
    try:
        result = subprocess.run(
            [
                str(ffprobe), "-v", "error",
                "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1",
                str(source_path),
            ],
            capture_output=True,
            timeout=15,
            check=False,
        )
        duration = float(result.stdout.decode().strip())
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return 1.0
    if not duration or duration <= 0:
        return 1.0
    return min(duration * 0.1, 30.0)


def _local_source_path(fs_node: FsNode) -> Path | None:
    """Real filesystem path for local-disk backends (fast seek for ffprobe)."""
    backend = fs_node.file.backend
    root = getattr(backend, "root", None)
    if root is None:
        return None
    try:
        relative = PurePosixPath(fs_node.object_key)
        if relative.is_absolute() or ".." in relative.parts:
            return None
        return Path(root).joinpath(*relative.parts)
    except (TypeError, ValueError):
        return None


def _extract_frame(ffmpeg: str, fs_node: FsNode, offset: float, frame: Path) -> bool:
    """Decode ``offset`` seconds into the video and grab one frame.

    The source is streamed through stdin so this works for remote backends
    (S3/FTP) too; output seeking does not require a seekable input.
    """
    cmd = [
        ffmpeg, "-v", "error",
        "-i", "pipe:0",
        "-ss", f"{offset:.3f}",
        "-frames:v", "1",
        "-f", "image2",
        str(frame),
    ]
    process: subprocess.Popen | None = None
    try:
        with fs_node.file.open("rb") as source:
            process = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            try:
                assert process.stdin is not None
                shutil.copyfileobj(source, process.stdin, length=256 * 1024)
                process.stdin.close()
            except (BrokenPipeError, OSError):
                # ffmpeg exited early (e.g. unparseable stream); drain below.
                pass
            try:
                process.wait(timeout=FFMPEG_TIMEOUT_SECONDS)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
                return False
    except OSError:
        return False
    finally:
        if process is not None and process.poll() is None:
            process.kill()
    return frame.is_file() and frame.stat().st_size > 0


@dataclass
class PurgeStats:
    """Result of one ``purge_expired_previews`` run."""

    ttl_removed: int = 0
    lru_removed: int = 0
    stray_removed: int = 0
    bytes_freed: int = 0


def remove(stats: PurgeStats, size: int, entry: Path, dry_run: bool) -> None:
    stats.bytes_freed += size
    if not dry_run:
        entry.unlink(missing_ok=True)


def purge_expired_previews(
    ttl: timedelta | None = None,
    max_bytes: int | None = None,
    dry_run: bool = False,
    now=None,
) -> PurgeStats:
    """Delete previews unused longer than ``ttl``, then enforce the byte cap.

    A single ``os.scandir`` pass collects ``(mtime, size, path)`` for every
    cache entry; mtime doubles as the last-used marker (hits are touched by
    :func:`get_preview`). Leftover ``*.part``/``*.lock`` files from crashed
    generations older than :data:`PART_FILE_GRACE` are removed unconditionally.
    """
    ttl = settings.POLYFILE_PREVIEW_TTL if ttl is None else ttl
    max_bytes = settings.POLYFILE_PREVIEW_CACHE_MAX_BYTES if max_bytes is None else max_bytes
    stats = PurgeStats()
    root = preview_root()
    if not root.is_dir():
        return stats

    now: datetime.datetime = now or timezone.now()
    ttl_cutoff = (now - ttl).timestamp()
    stray_cutoff = (now - PART_FILE_GRACE).timestamp()

    entries: list[tuple[float, int, Path]] = []
    for variant_dir in root.iterdir():
        if not variant_dir.is_dir() or variant_dir.name not in PREVIEW_VARIANTS:
            continue
        for entry in variant_dir.iterdir():
            try:
                stat = entry.stat()
            except OSError:
                continue
            entries.append((stat.st_mtime, stat.st_size, entry))

    kept: list[tuple[float, int, Path]] = []
    for mtime, size, entry in entries:
        if entry.name.endswith((".part", ".lock")):
            if mtime < stray_cutoff:
                stats.stray_removed += 1
                remove(stats, size, entry, dry_run)
            else:
                # Still counts toward the cap so a crash loop cannot fill the disk.
                kept.append((mtime, size, entry))
            continue
        if mtime < ttl_cutoff:
            stats.ttl_removed += 1
            remove(stats, size, entry, dry_run)
        else:
            kept.append((mtime, size, entry))

    if max_bytes > 0:
        total = sum(size for _, size, _ in kept)
        for mtime, size, entry in sorted(kept):
            if total <= max_bytes:
                break
            stats.lru_removed += 1
            total -= size
            remove(stats, size, entry, dry_run)

    return stats
