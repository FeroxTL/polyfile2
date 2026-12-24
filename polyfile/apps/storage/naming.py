"""Shared leaf-name helpers.

Kept dependency-free so both the trash service and the sharing/link
lifecycle can use them without import cycles.
"""

import re
from uuid import UUID

from polyfile.apps.accounts.models import User
from polyfile.apps.storage.models import FsNode
from polyfile.core import exceptions

# "name (1000)" is the longest generated suffix: 7 characters.
RENAME_MAX_BASE_LENGTH = 255 - len(" (1000)")
RENAME_MAX_ATTEMPTS = 1000

# Cross-platform reserved characters (Windows/NTFS compatible), see AGENTS.md.
RESERVED_NAME_CHARACTERS = frozenset('<>:"/\\|?*')

# Matches a trailing "(N)" with an optional leading space, e.g. "foo(1)" or "foo (1)".
_TRAILING_NUMBERED = re.compile(r" ?\((\d+)\)\Z")


# Compound extensions (lowercase) are treated as a single unit when splitting.
_COMPOUND_EXTENSIONS = (
    ".tar.gz", ".tar.bz2", ".tar.xz", ".tar.Z", ".tar.lz4",
)


def _split_extension(base_name: str) -> tuple[str, str]:
    """Split leaf name into (stem, extension), aware of compound suffixes.

    Compound extensions like ``.tar.gz`` are matched first so the numbered
    variant lands before the full extension, not inside it.  Everything else
    falls back to the last-dot heuristic; a leading dot belongs to the name.
    """
    low = base_name.lower()
    for ext in _COMPOUND_EXTENSIONS:
        if low.endswith(ext) and len(low) > len(ext):
            return base_name[:-len(ext)], base_name[-len(ext):]
    index = base_name.rfind(".")
    if index <= 0:
        return base_name, ""
    return base_name[:index], base_name[index:]


def _first_free_numbered(
        owner: User,
        parent_id: UUID | None,
        base_name: str,
) -> str | None:
    """Numbered variant of *base_name* that no active sibling uses.

    When *base_name* already ends with a ``(N)`` suffix the number is
    incremented in place, preserving the original spacing style; otherwise a
    new ``" (N)"`` is appended.  Returns ``None`` when all attempts are taken.
    """
    stem, ext = _split_extension(base_name)

    match = _TRAILING_NUMBERED.search(stem)
    if match:
        had_space = match.group(0).startswith(" ")
        start_attempt = int(match.group(1)) + 1
        stem = stem[:match.start()]
        separator = " (" if had_space else "("
    else:
        start_attempt = 1
        separator = " ("

    # The numbered variant plus its extension must still fit into NAME_MAX_LENGTH.
    stem = stem[:max(RENAME_MAX_BASE_LENGTH - len(ext), 0)]

    taken = set(
        FsNode.active.filter(parent_id=parent_id, owner=owner)
        .filter(name__startswith=f"{stem}{separator}")
        .values_list("name", flat=True)
    )
    for attempt in range(start_attempt, start_attempt + RENAME_MAX_ATTEMPTS):
        candidate = f"{stem}{separator}{attempt}){ext}"
        if candidate not in taken:
            return candidate
    return None


def next_free_name(
        owner: User,
        parent_id: UUID | None,
        base_name: str,
) -> str:
    """First free name: ``base_name`` itself, then a numbered variant.

    The " (N)" goes before the extension separator so a generated name never
    hides the file's type: "report.pdf" becomes "report (1).pdf", while an
    extensionless name keeps it at the end ("note" -> "note (1)").

    When *base_name* already carries a ``(N)`` suffix the number is incremented
    in place instead of appending another, so uploading ``foo(1).csv`` next to
    an existing ``foo(1).csv`` yields ``foo(2).csv``.
    """
    if not FsNode.active.filter(parent_id=parent_id, owner=owner, name=base_name).exists():
        return base_name
    numbered = _first_free_numbered(owner, parent_id, base_name)
    if numbered is None:
        raise exceptions.FsNodeExistsError(
            detail=f'Can not find a free name for "{base_name}"',
        )
    return numbered


def suggest_numbered_name(
        owner: User,
        parent_id: UUID | None,
        base_name: str,
) -> str | None:
    """Best-effort numbered variant, or ``None`` when none is free.

    Never raises: callers only use it to prefill a prompt, and an exhausted
    range means the user types their own name.
    """
    return _first_free_numbered(owner, parent_id, base_name)


def validate_fs_node_name(name: str) -> None:
    """Raise ``InvalidFsNodeName`` when *name* violates the cross-platform rules.

    Besides the NTFS deny-list, non-printable characters (control chars, tabs,
    bidi overrides) are rejected: no filesystem accepts them as filenames, and
    they would reach archive ZIP entry names verbatim.
    """
    # TODO: add OS compatibility settings (maybe user.compat_devices)
    if not name:
        raise exceptions.InvalidFsNodeName(detail="Directory name is empty")
    if len(name) > 255:
        raise exceptions.InvalidFsNodeName(detail="Name is too long (255 characters max)")
    if name in (".", ".."):
        raise exceptions.InvalidFsNodeName(detail='Directory name can not be "." or ".."')
    bad = RESERVED_NAME_CHARACTERS.intersection(name) or "".join(
        ch for ch in name if not ch.isprintable()
    )
    if bad:
        raise exceptions.InvalidFsNodeName(
            detail=f'Name contains disallowed characters: {" ".join(repr(ch) for ch in sorted(bad))}',
        )
