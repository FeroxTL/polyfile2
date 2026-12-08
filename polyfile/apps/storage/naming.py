"""Shared leaf-name helpers.

Kept dependency-free so both the trash service and the sharing/link
lifecycle can use them without import cycles.
"""

from uuid import UUID

from polyfile.apps.accounts.models import User
from polyfile.apps.storage.models import FsNode
from polyfile.core import exceptions

# "name (1000)" is the longest generated suffix: 7 characters.
RENAME_MAX_BASE_LENGTH = 255 - len(" (1000)")
RENAME_MAX_ATTEMPTS = 1000


def next_free_name(
        owner: User,
        parent_id: UUID | None,
        base_name: str,
) -> str:
    """First free name: ``base_name`` itself, then ``base (N)`` candidates."""
    base = base_name[:RENAME_MAX_BASE_LENGTH]
    if not FsNode.active.filter(parent_id=parent_id, owner=owner, name=base).exists():
        return base
    taken = set(
        FsNode.active.filter(parent_id=parent_id, owner=owner)
        .filter(name__startswith=f"{base} (")
        .values_list("name", flat=True)
    )
    for attempt in range(1, RENAME_MAX_ATTEMPTS + 1):
        candidate = f"{base} ({attempt})"
        if candidate not in taken:
            return candidate
    raise exceptions.FsNodeExistsError(
        detail=f'Can not find a free name for "{base_name}"',
    )
