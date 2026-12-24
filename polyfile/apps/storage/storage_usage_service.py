"""Storage usage: flat file listing with space aggregates.

One request backs the "Storage management" page: a cursor-paginated list of
the user's own files in every lifecycle state plus two breakdowns (by MIME
group and by state) whose sums add up to the page total. Quota accounting is
not involved here; tombstones already charge for their bytes in quota usage,
so these numbers only make that charge visible.
"""

import typing

from django.db.models import Case, CharField, Count, Q, Sum, Value, When

from polyfile.apps.accounts.models import User
from polyfile.apps.storage import constants, pagination
from polyfile.apps.storage.models import FsNode

# The residual bucket has no MIME_GROUP_CHOICES key; it is a stable contract
# the UI links its "Other" segment to.
_OTHER_GROUP = "other"


def _group_filter(group: str) -> Q:
    """Narrow files to one MIME group; ``"other"`` excludes every known group."""
    if group == _OTHER_GROUP:
        combined = Q()
        for key, _label in constants.MIME_GROUP_CHOICES:
            combined |= constants.mime_group_filter(key)
        return ~combined
    return constants.mime_group_filter(group)


class State:
    """Lifecycle states of a listed file; keys are stable contract for the UI."""

    ACTIVE = "active"
    TRASHED = "trash"
    PENDING_PURGE = "pending_purge"


STATE_CHOICES = (
    (State.ACTIVE, "Active"),
    (State.TRASHED, "Trash"),
    (State.PENDING_PURGE, "Pending purge"),
)

# ``deleted_at`` is the tombstone written by the deletion worker when a subtree
# is marked for permanent removal; those rows only wait for the physical sweep.
_STATE_CASE = Case(
    When(deleted_at__isnull=False, then=Value(State.PENDING_PURGE)),
    When(trashed_at__isnull=False, then=Value(State.TRASHED)),
    default=Value(State.ACTIVE),
    output_field=CharField(),
)


def node_state(node: FsNode) -> str:
    """Return the lifecycle state of a fetched ``FsNode`` row."""
    if node.deleted_at is not None:
        return State.PENDING_PURGE
    if node.trashed_at is not None:
        return State.TRASHED
    return State.ACTIVE


def can_purge_node(node: FsNode) -> bool:
    """Whether one permanent-delete request can remove this listed row.

    Active files go through ``DELETE /fs-node/<id>?permanent=true``; trashed
    files have exactly one route — the trash endpoint — which accepts trash
    roots only (:func:`~polyfile.apps.storage.trash_service.is_trash_root`);
    tombstoned rows are already queued for the deletion worker.
    """
    if node.deleted_at is not None:
        return False
    if node.trashed_at is None:
        return True
    # Imported here: ``trash_service`` pulls in ``schemas``, which imports
    # this module, so a top-level import would be circular.
    from polyfile.apps.storage import trash_service

    return trash_service.is_trash_root(node.owner, node)


def list_storage_files(
    user: User,
    *,
    sort: str = pagination.DEFAULT_SORT,
    order: str = pagination.DEFAULT_ORDER,
    limit: int = pagination.DEFAULT_LIMIT,
    cursor: str | None = None,
    group: str | None = None,
) -> tuple[list[FsNode], str | None]:
    """Return one page of the user's files and the cursor of the next page.

    Directories and symlinks are excluded: they hold no bytes and never reach a
    tombstone state, so including them would distort the totals. ``group`` narrows
    the listing to one MIME group (or the residual ``"other"`` bucket). The
    cursor is signed against this exact listing
    (``storage_usage:<user pk>[:<group>]``), so it can neither be replayed
    against the file manager, another user's tree, nor a different filter.
    """
    base = FsNode.objects.filter(owner=user, type=FsNode.TypeChoices.FILE)
    # ``can_purge`` reads the parent (and the owner) of every row; prefetch
    # both so the schema dumps the page without N+1 queries.
    base = base.select_related("parent", "owner")
    if group is not None:
        base = base.filter(_group_filter(group))

    rows, next_cursor = pagination.paginate_children(
        base,
        limit=limit,
        cursor=cursor,
        sort=sort,
        order=order,
        context_key=(
            f"storage_usage:{user.pk}" if group is None
            else f"storage_usage:{user.pk}:{group}"
        ),
    )
    return rows, next_cursor


def storage_aggregates(user: User) -> dict[str, typing.Any]:
    """Return ``{"total", "by_type", "by_state"}`` over the whole listing.

    The breakdowns cover every state (not just the current page), and each one
    sums up to ``total`` — including an explicit ``other`` bucket for files
    whose MIME type falls outside the known groups.
    """
    base = FsNode.objects.filter(owner=user, type=FsNode.TypeChoices.FILE)

    totals = base.aggregate(bytes=Sum("size"), files=Count("id"))
    total = {"bytes": totals["bytes"] or 0, "files": totals["files"] or 0}

    # One indexed query per known group; the taxonomy in ``constants`` stays
    # disjoint (pinned by a contract test), so whatever is left is "other".
    by_type: list[dict[str, typing.Any]] = []
    classified_bytes = classified_files = 0
    for key, label in constants.MIME_GROUP_CHOICES:
        stats = base.filter(constants.mime_group_filter(key)).aggregate(
            bytes=Sum("size"), files=Count("id"),
        )
        by_type.append({
            "group": key,
            "label": label,
            "bytes": stats["bytes"] or 0,
            "files": stats["files"] or 0,
        })
        classified_bytes += stats["bytes"] or 0
        classified_files += stats["files"] or 0
    by_type.append({
        "group": "other",
        "label": "Other",
        "bytes": total["bytes"] - classified_bytes,
        "files": total["files"] - classified_files,
    })

    # Every state is always present, so the UI bars keep their segments stable.
    grouped = (
        base.annotate(state=_STATE_CASE)
        .values("state")
        .annotate(bytes=Sum("size"), files=Count("id"))
    )
    indexed = {row["state"]: row for row in grouped}
    by_state = [
        {
            "state": key,
            "label": label,
            "bytes": indexed.get(key, {}).get("bytes") or 0,
            "files": indexed.get(key, {}).get("files") or 0,
        }
        for key, label in STATE_CHOICES
    ]

    return {"total": total, "by_type": by_type, "by_state": by_state}
