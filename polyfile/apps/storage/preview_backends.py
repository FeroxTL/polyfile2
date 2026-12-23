"""Storage backends for generated preview files.

Previews are derived WebP files keyed by a content fingerprint. Generation
lives in ``preview_service``; a backend only stores, opens and removes
finished files and owns their naming inside its store.
"""

import os
import shutil
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import BinaryIO

from django.conf import settings


@dataclass(frozen=True)
class PreviewStream:
    """Preview bytes streamed through Django."""

    stream: BinaryIO


@dataclass(frozen=True)
class PreviewRedirect:
    """Preview served by a direct URL (e.g. a signed S3 link)."""

    url: str


PreviewResource = PreviewStream | PreviewRedirect


class PreviewBackend(ABC):
    """Minimal storage interface for generated preview files."""

    name: str = ""

    def object_name(self, content_key: str, variant: str) -> str:
        """Relative object name for one content key/variant pair."""
        return f"{variant}/{content_key}.webp"

    @abstractmethod
    def get(self, name: str) -> PreviewResource | None:
        """Return a resource serving an existing preview; ``None`` when missing."""

    @abstractmethod
    def save(self, name: str, content: BinaryIO) -> int:
        """Publish ``content`` under ``name`` and return its size in bytes."""

    @abstractmethod
    def delete(self, name: str) -> None:
        """Delete an object; missing objects are ignored."""

    @abstractmethod
    def exists(self, name: str) -> bool:
        """Return whether the object exists."""

    @abstractmethod
    def size(self, name: str) -> int:
        """Return the object size in bytes."""

    def remove_stray_files(
        self,
        *,
        variants: set[str],
        indexed_names: set[str],
        cutoff: float,
        dry_run: bool = False,
    ) -> tuple[int, int]:
        """Remove unindexed leftovers (partial, lock and orphan files).

        Returns ``(removed_count, bytes_freed)``. Remote backends rely on
        lifecycle rules and keep this no-op by default.
        """
        return 0, 0


class LocalPreviewBackend(PreviewBackend):
    """Stores previews on the local disk under ``POLYFILE_PREVIEW_DIR``."""

    name = "local"
    chunk_size = 64 * 1024

    @property
    def root(self) -> Path:
        return Path(settings.POLYFILE_PREVIEW_DIR)

    def _path(self, name: str) -> Path:
        """Resolve ``name`` inside the cache root and reject traversal."""
        relative = PurePosixPath(name)
        if relative.is_absolute() or ".." in relative.parts:
            raise ValueError(f"Invalid preview object name: {name!r}")
        root = self.root.resolve()
        path = (root / Path(*relative.parts)).resolve()
        if not path.is_relative_to(root):
            raise ValueError(f"Preview path escapes the cache root: {name!r}")
        return path

    def get(self, name: str) -> PreviewResource | None:
        try:
            return PreviewStream(self._path(name).open("rb"))
        except OSError:
            return None

    def save(self, name: str, content: BinaryIO) -> int:
        """Atomically publish ``content`` under ``name``."""
        destination = self._path(name)
        destination.parent.mkdir(parents=True, exist_ok=True)
        partial = destination.with_name(destination.name + ".part")
        try:
            with partial.open("wb") as target:
                shutil.copyfileobj(content, target, length=self.chunk_size)
                target.flush()
                os.fsync(target.fileno())
            size = partial.stat().st_size
            os.replace(partial, destination)
        except BaseException:
            partial.unlink(missing_ok=True)
            raise
        return size

    def delete(self, name: str) -> None:
        self._path(name).unlink(missing_ok=True)

    def exists(self, name: str) -> bool:
        return self._path(name).is_file()

    def size(self, name: str) -> int:
        return self._path(name).stat().st_size

    def remove_stray_files(
        self,
        *,
        variants: set[str],
        indexed_names: set[str],
        cutoff: float,
        dry_run: bool = False,
    ) -> tuple[int, int]:
        root = self.root
        if not root.is_dir():
            return 0, 0
        removed = 0
        freed = 0
        for variant_dir in root.iterdir():
            if not variant_dir.is_dir() or variant_dir.name not in variants:
                continue
            for entry in variant_dir.iterdir():
                if not entry.is_file():
                    continue
                try:
                    stat = entry.stat()
                except OSError:
                    continue
                if entry.name.endswith((".part", ".lock")):
                    if stat.st_mtime >= cutoff:
                        continue
                else:
                    if f"{variant_dir.name}/{entry.name}" in indexed_names:
                        continue
                    if stat.st_mtime >= cutoff:
                        continue
                removed += 1
                freed += stat.st_size
                if not dry_run:
                    entry.unlink(missing_ok=True)
        return removed, freed
