"""Storage backends for generated preview files.

Previews are derived WebP files keyed by a content fingerprint. Generation
lives in ``preview_service``; a backend only stores, opens and removes
finished files and owns their naming inside its store.
"""

from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import BinaryIO

PREVIEW_CONTENT_TYPE = "image/webp"


@dataclass(frozen=True)
class PreviewStream:
    """Preview bytes streamed through Django."""

    stream: BinaryIO


@dataclass(frozen=True)
class PreviewRedirect:
    """Preview served by a direct URL (e.g. a signed S3 link)."""

    url: str


PreviewResource = PreviewStream | PreviewRedirect


class PreviewBackendError(OSError):
    """A preview backend failed to read, write or delete an object."""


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
