"""Lazy generation and caching of FsNode preview images.

Previews are derived, ephemeral data — never stored in user storage backends —
keyed by a content fingerprint (``FsNode.md5`` with a node/timestamp
fallback), so renames and moves keep URLs stable while replacements invalidate
implicitly. Files are stored through a ``PreviewBackend`` (``local`` by
default) and indexed in ``PreviewEntry`` for cleanup; stale entries are removed
by the ``purge_expired_previews`` command.
"""
import datetime
import logging
import os
import shutil
import subprocess
import tempfile
import time
import uuid
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path, PurePosixPath
from typing import BinaryIO

from django import http
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.db import DatabaseError, IntegrityError, transaction
from django.http import HttpRequest
from django.http.response import HttpResponseBase
from django.utils import timezone
from django.utils.translation import gettext as _
from PIL import Image, ImageOps, UnidentifiedImageError

from polyfile.apps.storage.models import FsNode, PreviewEntry, PreviewGenerationLease
from polyfile.apps.storage.preview_backends import (
    PreviewBackend,
    PreviewRedirect,
    PreviewResource,
    PreviewStream,
    backend_identifier,
    resolve_preview_backend_class,
)
from polyfile.core.exceptions import HttpException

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

# Single-flight generation: a per-key DB lease is held during generation. A
# second request returns ``PreviewNotReady`` immediately instead of polling;
# leases older than this are taken over (crashed workers).
LOCK_STALE_SECONDS = 600.0

# Host-local concurrency cap uses numbered slot lock files in this directory.
SLOTS_DIR_NAME = ".slots"

# Retry-After (seconds) sent when generation is busy.
PREVIEW_RETRY_AFTER_SECONDS = 2

# Cache hits update ``last_accessed_at`` at most once per interval, so viewing
# a gallery does not issue a DB write for every image.
ACCESS_TOUCH_INTERVAL = timedelta(minutes=5)

# Leftover ``*.part``/``*.lock`` files and unindexed legacy preview files are
# removed once older than this.
PART_FILE_GRACE = timedelta(hours=1)

FFMPEG_TIMEOUT_SECONDS = 60


class PreviewNotReady(HttpException):
    """Preview generation is busy; the client should retry later."""

    status_code = 423
    error_code = "PreviewNotReady"
    description = _("Preview is being generated.")


def preview_root() -> Path:
    """Local directory that holds host-local preview state (slots, temp)."""
    return Path(settings.POLYFILE_PREVIEW_DIR)


def get_preview_backend(name: str | None = None) -> PreviewBackend:
    """Return the active preview backend or the one identified by ``name``.

    ``name`` is a built-in alias (``local``, ``s3``) or a dotted path to a
    ``PreviewBackend`` subclass; ``PreviewEntry.backend`` uses the same
    identifiers.
    """
    identifier = name or settings.POLYFILE_PREVIEW_BACKEND
    return resolve_preview_backend_class(identifier)()


def content_key(fs_node: FsNode) -> str:
    """Content fingerprint used as the cache key (and ETag)."""
    if fs_node.md5:
        return fs_node.md5
    return f"{fs_node.pk}_{int(fs_node.modified_at.timestamp())}"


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


def get_preview(fs_node: FsNode, variant: str) -> PreviewResource | None:
    """Return a resource serving the cached preview, generating it lazily.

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

    backend = get_preview_backend()
    key = content_key(fs_node)
    cached = _get_cached(backend, key, variant)
    if cached is not None:
        return cached
    return _generate_with_lock(fs_node, variant, key, backend)


def preview_response(
    request: HttpRequest,
    fs_node: FsNode,
    variant: str,
) -> HttpResponseBase | None:
    """Build the response serving ``variant``, or ``None`` when unavailable.

    Raises ``PreviewNotReady`` when generation is busy. The owner API and the
    public share view share this path and only differ in error reporting.
    """
    resource = get_preview(fs_node, variant)
    if resource is None:
        return None
    etag = f'"{content_key(fs_node)}"'
    headers = {
        "Cache-Control": "private, max-age=86400",
        "ETag": etag,
    }
    if request.headers.get("If-None-Match") == etag:
        if isinstance(resource, PreviewStream):
            resource.stream.close()
        return http.HttpResponseNotModified(headers=headers)
    if isinstance(resource, PreviewRedirect):
        return http.HttpResponseRedirect(resource.url)
    return http.FileResponse(
        resource.stream,
        content_type="image/webp",
        headers=headers,
    )


def _index_entry(key: str, variant: str, backend_name: str, size: int) -> PreviewEntry:
    entry, _created = PreviewEntry.objects.update_or_create(
        content_key=key,
        variant=variant,
        defaults={
            "backend": backend_name,
            "size": size,
            "last_accessed_at": timezone.now(),
        },
    )
    return entry


def _touch_entry(entry: PreviewEntry, now: datetime.datetime | None = None) -> None:
    now = now or timezone.now()
    if entry.last_accessed_at and now - entry.last_accessed_at < ACCESS_TOUCH_INTERVAL:
        return
    PreviewEntry.objects.filter(pk=entry.pk).update(last_accessed_at=now)
    entry.last_accessed_at = now


def _get_cached(backend: PreviewBackend, key: str, variant: str) -> PreviewResource | None:
    """Serve an indexed object, adopting legacy files that predate the index."""
    name = backend.object_name(key, variant)
    entry = PreviewEntry.objects.filter(content_key=key, variant=variant).first()
    if entry is not None:
        resource = backend.get(name)
        if resource is None:
            # The index row outlived the object (manual cleanup/failed write).
            PreviewEntry.objects.filter(pk=entry.pk).delete()
            return None
        _touch_entry(entry)
        return resource
    if not backend.exists(name):
        return None
    try:
        size = backend.size(name)
    except OSError:
        return None
    _index_entry(key, variant, backend_identifier(backend), size)
    resource = backend.get(name)
    if resource is None:
        PreviewEntry.objects.filter(content_key=key, variant=variant).delete()
        return None
    return resource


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


def _acquire_lease(key: str, variant: str) -> str | None:
    """Acquire a cross-host generation lease.

    Returns the owner token on success, an empty string when the database is
    unavailable (fail-open), or ``None`` when another worker holds the lease.
    """
    now = timezone.now()
    token = str(uuid.uuid4())
    expires_at = now + timedelta(seconds=LOCK_STALE_SECONDS)
    try:
        with transaction.atomic():
            PreviewGenerationLease.objects.create(
                content_key=key,
                variant=variant,
                token=token,
                expires_at=expires_at,
            )
        return token
    except IntegrityError:
        updated = PreviewGenerationLease.objects.filter(
            content_key=key,
            variant=variant,
            expires_at__lte=now,
        ).update(token=token, expires_at=expires_at)
        return token if updated else None
    except DatabaseError:
        logger.warning("Preview lease unavailable; generating without it", exc_info=True)
        return ""


def _release_lease(key: str, variant: str, token: str) -> None:
    if not token:
        return
    try:
        PreviewGenerationLease.objects.filter(
            content_key=key,
            variant=variant,
            token=token,
        ).delete()
    except DatabaseError:
        logger.warning("Could not release preview lease", exc_info=True)


def _generate_with_lock(
    fs_node: FsNode,
    variant: str,
    key: str,
    backend: PreviewBackend,
) -> PreviewResource | None:
    """Generate one preview once, across hosts (lease) and locally (slots)."""
    name = backend.object_name(key, variant)
    lease = _acquire_lease(key, variant)
    if lease is None:
        cached = _get_cached(backend, key, variant)
        if cached is not None:
            # Another worker just finished generating it.
            return cached
        raise PreviewNotReady("Preview is being generated.")

    slot = None
    try:
        slot = _acquire_slot()
        cached = _get_cached(backend, key, variant)
        if cached is not None:
            return cached
        with tempfile.TemporaryDirectory(prefix="polyfile-preview-gen-") as tmp_dir:
            partial = Path(tmp_dir) / f"{key}.webp"
            if not _generate(fs_node, variant, partial):
                return None
            try:
                with partial.open("rb") as source:
                    size = backend.save(name, source)
            except OSError:
                logger.warning("Could not store preview %s", name, exc_info=True)
                return None
        _index_entry(key, variant, backend_identifier(backend), size)
        return backend.get(name)
    finally:
        if slot is not None:
            slot.unlink(missing_ok=True)
        _release_lease(key, variant, lease)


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


def _resize_image(source: BinaryIO, dest: Path, edge: int) -> bool:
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


def _delete_entry(entry: PreviewEntry, dry_run: bool) -> bool:
    """Delete the object and the index row; ``False`` keeps the row for retry."""
    try:
        backend = get_preview_backend(entry.backend)
    except ImproperlyConfigured:
        logger.warning(
            "Preview entry %s references unknown backend %r",
            entry.pk,
            entry.backend,
        )
        return False
    if dry_run:
        return True
    name = backend.object_name(entry.content_key, entry.variant)
    try:
        backend.delete(name)
    except OSError:
        logger.warning("Could not delete preview object %s", name, exc_info=True)
        return False
    entry.delete()
    return True


def purge_expired_previews(
    ttl: timedelta | None = None,
    max_bytes: int | None = None,
    dry_run: bool = False,
    now: datetime.datetime | None = None,
) -> PurgeStats:
    """Delete previews unused longer than ``ttl``, then enforce the byte cap.

    TTL/LRU decisions come from the ``PreviewEntry`` index. The active backend
    also removes unindexed leftovers (``*.part``/``*.lock`` and legacy preview
    files without an index row) older than :data:`PART_FILE_GRACE`.
    """
    ttl = settings.POLYFILE_PREVIEW_TTL if ttl is None else ttl
    max_bytes = settings.POLYFILE_PREVIEW_CACHE_MAX_BYTES if max_bytes is None else max_bytes
    stats = PurgeStats()
    now: datetime.datetime = now or timezone.now()
    ttl_cutoff = now - ttl

    entries = list(PreviewEntry.objects.order_by("last_accessed_at", "pk"))
    kept: list[PreviewEntry] = []
    for entry in entries:
        expired = entry.last_accessed_at < ttl_cutoff
        if expired and _delete_entry(entry, dry_run=dry_run):
            stats.ttl_removed += 1
            stats.bytes_freed += entry.size
            continue
        kept.append(entry)

    if max_bytes > 0:
        total = sum(entry.size for entry in kept)
        remaining: list[PreviewEntry] = []
        for entry in kept:
            if total <= max_bytes:
                remaining.append(entry)
                continue
            if _delete_entry(entry, dry_run=dry_run):
                stats.lru_removed += 1
                total -= entry.size
                stats.bytes_freed += entry.size
            else:
                remaining.append(entry)
        kept = remaining

    backend = get_preview_backend()
    active_identifier = backend_identifier(backend)
    indexed_source = entries if dry_run else kept
    indexed_names = {
        backend.object_name(entry.content_key, entry.variant)
        for entry in indexed_source
        if entry.backend == active_identifier
    }
    stray_removed, stray_bytes = backend.remove_stray_files(
        variants=set(PREVIEW_VARIANTS),
        indexed_names=indexed_names,
        cutoff=(now - PART_FILE_GRACE).timestamp(),
        dry_run=dry_run,
    )
    stats.stray_removed += stray_removed
    stats.bytes_freed += stray_bytes
    return stats
