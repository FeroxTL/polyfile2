"""Preview storage backends and their registry.

Built-in backends are referenced by dotted paths and imported on demand, so
the optional ``s3`` backend (and ``boto3``) is never loaded unless used.
"""

from __future__ import annotations

from django.core.exceptions import ImproperlyConfigured
from django.utils.module_loading import import_string

from polyfile.apps.storage.preview_backends.base import (
    PREVIEW_CONTENT_TYPE,
    PreviewBackend,
    PreviewBackendError,
    PreviewRedirect,
    PreviewResource,
    PreviewStream,
)
from polyfile.apps.storage.preview_backends.local import LocalPreviewBackend

BUILTIN_PREVIEW_BACKENDS: dict[str, str] = {
    "local": "polyfile.apps.storage.preview_backends.local.LocalPreviewBackend",
    "s3": "polyfile.apps.storage.preview_backends.s3.S3PreviewBackend",
}


def resolve_preview_backend_class(identifier: str) -> type[PreviewBackend]:
    """Resolve a built-in alias or a dotted path to a ``PreviewBackend``."""
    dotted = BUILTIN_PREVIEW_BACKENDS.get(identifier)
    if dotted is None:
        if "." not in identifier:
            raise ImproperlyConfigured(f"Unknown preview backend: {identifier!r}")
        dotted = identifier
    try:
        candidate = import_string(dotted)
    except ImportError as exc:
        raise ImproperlyConfigured(
            f"Cannot import preview backend {identifier!r}: {exc}",
        ) from exc
    if isinstance(candidate, type) and issubclass(candidate, PreviewBackend):
        return candidate
    raise ImproperlyConfigured(
        f"Preview backend {identifier!r} is not a PreviewBackend subclass.",
    )


def backend_identifier(backend: PreviewBackend) -> str:
    """Stable identifier stored in ``PreviewEntry.backend``.

    Built-in backends use their short alias; third-party backends use their
    dotted class path so purge can import them after the active backend
    setting changes.
    """
    cls = type(backend)
    dotted = f"{cls.__module__}.{cls.__qualname__}"
    for alias, path in BUILTIN_PREVIEW_BACKENDS.items():
        if path == dotted:
            return alias
    return dotted


def __getattr__(name: str) -> type[PreviewBackend]:
    if name == "S3PreviewBackend":
        from polyfile.apps.storage.preview_backends.s3 import S3PreviewBackend

        return S3PreviewBackend
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


__all__ = [
    "BUILTIN_PREVIEW_BACKENDS",
    "PREVIEW_CONTENT_TYPE",
    "LocalPreviewBackend",
    "PreviewBackend",
    "PreviewBackendError",
    "PreviewRedirect",
    "PreviewResource",
    "PreviewStream",
    "backend_identifier",
    "resolve_preview_backend_class",
]
