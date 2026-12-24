"""Trash (recycle bin) services.

Trash state lives on ``FsNode`` (``trashed_at`` / ``trash_batch_id`` /
``trash_purge_after`` / ``trash_retained_at``); see the trash feature plan for
the state model and invariants. This module implements:

- ``trash_fs_node``: move a node (and its active subtree) to the trash.
- ``restore_fs_node``: restore a trash entry, resolving hidden scaffolding
  and trashed ancestors on the way.
- ``purge_trash_entry`` / ``empty_trash``: permanent removal of trash entries
  (nested trash entries survive and stay visible).
- ``enqueue_expired_trash_purges``: TTL sweep (creates deletion jobs).
- ``reap_trash_scaffolding``: remove retained directories that no longer
  protect anything.
"""

import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from django.conf import settings
from django.db import IntegrityError, models, transaction
from django.db.models import F, Q
from django.db.models.deletion import ProtectedError
from django.utils.timezone import now
from django_cte import CTE, with_cte

from polyfile.apps.accounts.models import User
from polyfile.apps.quota import services as quota_services
from polyfile.apps.share.models import SharedNode
from polyfile.apps.storage.archive import cancel_archive_jobs_for_subtree
from polyfile.apps.storage.constants import (
    RESTORE_CONFLICT_CHOICES,
    RESTORE_CONFLICT_FAIL,
    RESTORE_CONFLICT_RENAME,
)
from polyfile.apps.storage.models import (
    FsNode,
    FsNodeDeletionJob,
    NodeAccessGrant,
    TempUpload,
)
from polyfile.apps.storage.naming import next_free_name
from polyfile.apps.storage.node_access import materialize_grant_alias
from polyfile.apps.storage.resolver import ensure_can_write, resolve_node
from polyfile.apps.storage.utils import DeletionMode, mark_subtree_for_deletion
from polyfile.core import exceptions


@dataclass
class RestoreResult:
    """Outcome of :func:`restore_fs_node`."""
    node: FsNode
    # Trash entries restored implicitly (trashed ancestors of the target).
    restored_entries: list[FsNode] = field(default_factory=list)
    # Side effects on the way: merges and renames.
    notices: list[dict] = field(default_factory=list)


def get_trash_ttl() -> timedelta:
    """TTL for trash entries; purged automatically after it expires."""
    return timedelta(days=getattr(settings, "POLYFILE_TRASH_TTL_DAYS", 30))


def get_trash_root_filter() -> Q:
    """Filter selecting trash entry roots (visible entries, invariant I2)."""
    return Q(parent__isnull=True) | Q(parent__trashed_at__isnull=True) | ~Q(
        parent__trash_batch_id=F("trash_batch_id")
    )


def get_trash_roots(user: User | None = None) -> models.QuerySet[FsNode]:
    """Queryset of visible trash entry roots, newest first.

    With a user, entries of the user's own tree and entries the user trashed
    inside foreign trees (``trashed_by``) are visible; purge paths enforce
    ownership separately.
    """
    queryset = FsNode.trash.all()
    if user is not None:
        queryset = queryset.filter(Q(owner=user) | Q(trashed_by=user))
    return queryset.filter(get_trash_root_filter()).select_related(
        "owner", "trashed_by",
    ).order_by("-trashed_at")


def trash_fs_node(user: User, node_id: uuid.UUID) -> FsNode:
    """
    Move an FsNode (and its active subtree) to the trash.

    The subtree is marked with a fresh ``trash_batch_id``; nodes that are
    already trashed (nested entries) keep their own batch and TTL. Shares are
    revoked, temp uploads are cancelled and archive jobs are released. The
    trash entry belongs to the node's owner; ``trashed_by`` records who
    removed it (a recipient with an editor grant).

    A shared folder link (alias) is not trashed: removing it leaves the
    share — the alias row is deleted at once and its grant is marked ``left``.

    :raises HttpException: If the node is not an accessible active node.
    :return: The trashed root node (or the removed alias instance).
    """
    fs_node, access = resolve_node(user, node_id)
    ensure_can_write(access)

    if fs_node.is_symlink:
        with transaction.atomic():
            NodeAccessGrant.objects.filter(link_node=fs_node).update(
                state=NodeAccessGrant.State.LEFT,
                link_node=None,
                updated_at=now(),
            )
            FsNode.objects.filter(pk=fs_node.pk, type=FsNode.TypeChoices.SYMLINK).delete()
        return fs_node

    owner = fs_node.owner
    trashed_time = now()
    batch_id = uuid.uuid4()
    with transaction.atomic():
        # Recurse over all objects: the subtree may contain nested trash
        # entries, which must keep their own batch and TTL.
        cte = _subtree_cte(fs_node, owner)
        rows = with_cte(cte, select=cte.join(FsNode, pk=cte.col.pk).values("pk"))
        subtree_ids = [row["pk"] for row in rows]

        # Shared folder links inside the subtree are never trashed: they
        # carry no data and their grants are marked as left immediately.
        alias_ids = list(
            FsNode.objects.filter(
                pk__in=subtree_ids, type=FsNode.TypeChoices.SYMLINK,
            ).values_list("pk", flat=True)
        )

        FsNode.objects.filter(
            pk__in=subtree_ids,
            trashed_at__isnull=True,
            trash_retained_at__isnull=True,
        ).exclude(pk__in=alias_ids).update(
            trashed_at=trashed_time,
            trashed_by=user,
            trash_batch_id=batch_id,
            trash_purge_after=trashed_time + get_trash_ttl(),
        )
        if alias_ids:
            NodeAccessGrant.objects.filter(link_node_id__in=alias_ids).update(
                state=NodeAccessGrant.State.LEFT,
                link_node=None,
                updated_at=trashed_time,
            )
            FsNode.objects.filter(pk__in=alias_ids).delete()
        # Aliases pointing into the trashed subtree lose their link row, but
        # their grants stay accepted: restoring the subtree re-materializes
        # the aliases.
        link_alias_ids = list(
            FsNode.objects.filter(link_target_id__in=subtree_ids)
            .values_list("pk", flat=True)
        )
        if link_alias_ids:
            NodeAccessGrant.objects.filter(link_node_id__in=link_alias_ids).update(
                link_node=None,
                updated_at=trashed_time,
            )
            FsNode.objects.filter(pk__in=link_alias_ids).delete()
        # Revoke shares
        SharedNode.objects.filter(root_fs_node_id__in=subtree_ids, revoked_at__isnull=True).update(
            revoked_at=trashed_time,
        )
        # Cancel temp uploads
        TempUpload.objects.filter(fs_node_id__in=subtree_ids).delete()
        # Release archive manifests so a later purge is not blocked
        cancel_archive_jobs_for_subtree(subtree_ids)

    fs_node.refresh_from_db()
    return fs_node


def _subtree_cte(fs_node: FsNode, owner: User) -> CTE:
    """Recursive CTE selecting ``fs_node`` and all its descendants."""
    return CTE.recursive(
        lambda cte: FsNode.objects.filter(pk=fs_node.pk, owner=owner)
        .values("pk")
        .union(
            cte.join(FsNode, parent_id=cte.col.pk).values("pk"),
            all=True,
        )
    )


def _get_trash_entry(
        user: User,
        entry_id: uuid.UUID,
        *,
        require_owner: bool = False,
) -> FsNode:
    """Fetch a trash entry root visible to ``user``.

    The entry's tree always belongs to ``entry.owner``; ``require_owner``
    restricts purge operations to the tree owner.
    """
    try:
        entry = FsNode.trash.get(id=entry_id)
    except FsNode.DoesNotExist:
        raise exceptions.FsNodeNotFoundError(
            detail=f'Can not access trash entry "{entry_id}" - no such entry',
        )
    if require_owner:
        if entry.owner_id != user.pk:
            raise exceptions.FsNodeNotFoundError(
                detail=f'Can not access trash entry "{entry_id}" - no such entry',
            )
    elif entry.owner_id != user.pk and entry.trashed_by_id != user.pk:
        raise exceptions.FsNodeNotFoundError(
            detail=f'Can not access trash entry "{entry_id}" - no such entry',
        )
    if not is_trash_root(entry.owner, entry):
        # Only top-level entries can be restored or purged.
        raise exceptions.FsNodeNotFoundError(
            detail=f'Can not access trash entry "{entry_id}" - no such entry',
        )
    return entry


def is_trash_root(owner: User, entry: FsNode) -> bool:
    """Invariant I2: the entry is not nested inside another trash entry."""
    if entry.parent_id is None:
        return True
    try:
        # The storage usage listing prefetches the parent; a single-entry
        # fetch (``_get_trash_entry``) lazy-loads it instead.
        parent = entry.parent
    except FsNode.DoesNotExist:
        # Defensive: a dangling parent cannot exist for a trashed node.
        return True
    if parent.owner_id != owner.pk:
        return True
    return not parent.trashed_at or parent.trash_batch_id != entry.trash_batch_id


def restore_fs_node(
        user: User,
        entry_id: uuid.UUID,
        on_conflict: str = RESTORE_CONFLICT_FAIL,
) -> RestoreResult:
    """
    Restore a trash entry to its original location.

    The node stays attached to its parent, so it always lands on the exact
    path stored in the database. Hidden scaffolding on the way is un-hidden
    (merging into an active same-name directory when needed) and trashed
    ancestors are restored first (their entries are restored implicitly).

    :param user: Entry owner.
    :param entry_id: Trash entry root UUID.
    :param on_conflict: ``fail`` (409 on a name conflict) or ``rename``
        (restore as ``name (N)``).
    :raises HttpException: Unknown entry, unknown conflict mode or a name
        conflict (a racing restore may settle one through the partial unique
        constraint even when the lookup saw none).
    :return: :class:`RestoreResult` with the restored node, the implicitly
        restored entries and the notices (merges/renames) collected on the way.
    """
    if on_conflict not in RESTORE_CONFLICT_CHOICES:
        raise exceptions.BadRequest(detail=f'Unknown on_conflict value: "{on_conflict}"')

    entry = _get_trash_entry(user, entry_id)
    owner = entry.owner

    restored_entries: list[FsNode] = []
    notices: list[dict] = []
    with transaction.atomic():
        _restore_entry(owner, entry, on_conflict, restored_entries, notices)
        # Accepted grants on the restored nodes re-materialize the recipients'
        # aliases (they were removed when the subtree was trashed); this must
        # commit together with the restore itself.
        restored_ids = [entry.pk, *[restored.pk for restored in restored_entries]]
        for grant in NodeAccessGrant.objects.filter(
            node_id__in=restored_ids,
            state=NodeAccessGrant.State.ACCEPTED,
            revoked_at__isnull=True,
        ):
            materialize_grant_alias(grant)

    # The batch UPDATE happened in SQL; refresh every returned node.
    entry.refresh_from_db()
    for restored in restored_entries:
        restored.refresh_from_db()

    return RestoreResult(node=entry, restored_entries=restored_entries, notices=notices)


def _restore_entry(
        owner: User,
        entry: FsNode,
        on_conflict: str,
        restored_entries: list[FsNode],
        notices: list[dict],
) -> None:
    """Restore one trash entry inside an active ancestor chain.

    The entry itself is not added to ``restored_entries``; only implicitly
    restored ancestors are reported there (by ``_ensure_ancestors_active``).
    """
    # Lock and re-check under the row lock: a concurrent purge may have
    # committed between the unlocked entry fetch in restore_fs_node and here.
    if FsNode.trash.select_for_update().filter(pk=entry.pk, owner=owner).first() is None:
        raise exceptions.FsNodeNotFoundError(
            detail=f'Can not access trash entry "{entry.pk}" - no such entry',
        )
    _ensure_ancestors_active(owner, entry, restored_entries, notices)
    # A merge on the way may have re-parented the entry into another directory.
    entry.refresh_from_db()

    conflict = _active_sibling_conflict_error(owner, entry.parent_id, entry.name)
    if conflict is not None and on_conflict != RESTORE_CONFLICT_RENAME:
        raise conflict

    # Rename and activation share one savepoint: a lookup can miss a racer
    # that activated the name between the check and the write, so the partial
    # unique constraint settles it. The except sits outside ``atomic()`` like
    # ``rename_fs_node``: the savepoint rolls back first, keeping the outer
    # transaction (wrapped by Django tests) usable for the lookup query.
    try:
        with transaction.atomic():
            if on_conflict == RESTORE_CONFLICT_RENAME and FsNode.active.filter(
                    parent_id=entry.parent_id, name=entry.name, owner=owner).exists():
                entry.name = next_free_name(owner, entry.parent_id, entry.name)
                entry.save(update_fields=("name",))
                notices.append({"type": "renamed", "name": entry.name})

            FsNode.objects.filter(owner=owner, trash_batch_id=entry.trash_batch_id).update(
                trashed_at=None,
                trashed_by=None,
                trash_batch_id=None,
                trash_purge_after=None,
            )
    except IntegrityError as exc:
        # A concurrent restore/rename activated the name after our lookup.
        racer = _active_sibling_conflict_error(owner, entry.parent_id, entry.name)
        if racer is not None:
            raise racer from exc
        raise


def _active_sibling_conflict_error(
        owner: User,
        parent_id: uuid.UUID | None,
        name: str,
) -> exceptions.FsNodeExistsError | None:
    """FsNodeExistsError describing the active sibling with ``name`` under
    ``parent_id``, or None when there is none.

    The partial unique constraint on active (name, parent, storage_key) is the
    final arbiter of name races that a plain lookup can miss, so every write
    path must map IntegrityError through here instead of leaking it as 500.
    """
    existing = FsNode.active.filter(parent_id=parent_id, name=name, owner=owner).first()
    if existing is None:
        return None
    return exceptions.FsNodeExistsError(
        detail=f'{existing.get_type_display()} named "{existing.name}" already exists',
        extra={
            "existing_node_id": str(existing.pk),
            "existing_type": existing.type,
        },
    )


def _ensure_ancestors_active(
        owner: User,
        node: FsNode,
        restored_entries: list[FsNode],
        notices: list[dict],
) -> None:
    """Make the whole parent chain of ``node`` active."""
    if node.parent_id is None:
        return
    parent = FsNode.objects.filter(pk=node.parent_id, owner=owner).first()
    if parent is None:
        # Defensive: a dangling parent cannot exist for a trashed node.
        return
    if parent.trash_retained_at is not None:
        _unhide(owner, parent, restored_entries, notices)
    elif parent.trashed_at is not None:
        batch_root = _find_batch_root(owner, parent)
        # Implicit chain restores rename on conflict to keep the restore
        # seamless; the event is reported to the user.
        _restore_entry(owner, batch_root, RESTORE_CONFLICT_RENAME, restored_entries, notices)
        restored_entries.append(batch_root)


def _unhide(
        owner: User,
        retained: FsNode,
        restored_entries: list[FsNode],
        notices: list[dict],
) -> None:
    """
    Make a retained scaffolding directory visible again.

    The ancestors are resolved first: merging this node into an active
    same-name sibling must happen while its subtree is still retained or
    trashed (excluded from the unique constraints).

    If an active sibling with the same name exists, the scaffolding is merged
    into it (directories) or renamed (when the sibling is a file). Only the
    path of the restored entry is un-hidden.
    """
    _ensure_ancestors_active(owner, retained, restored_entries, notices)
    # An ancestor merge may have re-parented this node.
    retained.refresh_from_db()

    conflict = FsNode.active.filter(
        parent_id=retained.parent_id, name=retained.name, owner=owner
    ).first()
    if conflict is not None:
        if conflict.is_directory and retained.is_directory:
            # Merge: re-parent the retained subtree into the active directory
            # and drop the scaffolding row. Retained subtrees contain only
            # trashed/retained/tombstoned nodes, so no unique constraint can
            # be violated here.
            FsNode.objects.filter(parent_id=retained.pk).update(parent=conflict)
            # Queryset delete avoids FsNode.delete(), which would try to
            # remove a storage object (retained nodes are directories).
            try:
                FsNode.objects.filter(pk=retained.pk).delete()
            except ProtectedError as exc:
                raise exceptions.FsNodeExistsError(
                    detail=f'Can not merge "{retained.name}" - it is still referenced by an archive snapshot',
                ) from exc
            # The scaffolding row is gone: return its node slot to the quota.
            quota_services.release_nodes(owner, 1)
            notices.append({"type": "merged", "name": conflict.name})
            # The merge target's chain is already active.
            return
        # A directory can not be merged into a file: rename instead.
        retained.name = next_free_name(owner, retained.parent_id, retained.name)
        notices.append({"type": "renamed", "name": retained.name})

    retained.trash_retained_at = None
    retained.save(update_fields=("trash_retained_at", "name"))


def _find_batch_root(owner: User, node: FsNode) -> FsNode:
    """Topmost trashed node sharing ``node``'s trash batch."""
    current = node
    while current.parent_id is not None:
        parent = FsNode.objects.filter(pk=current.parent_id, owner=owner).only(
            "trashed_at", "trash_batch_id"
        ).first()
        if parent is None or not parent.trashed_at or parent.trash_batch_id != current.trash_batch_id:
            break
        current = parent
    return current


def _next_free_name(owner: User, parent_id: uuid.UUID | None, base_name: str) -> str:
    """First free ``base (N)`` name among the active siblings."""
    return next_free_name(owner, parent_id, base_name)


def purge_trash_entry(user: User, entry_id: uuid.UUID) -> FsNodeDeletionJob:
    """
    Permanently remove a trash entry.

    Only the tree owner can purge. The entry's own batch is tombstoned and
    physically removed by the worker. Nested trash entries (foreign batches)
    survive and stay visible; their ancestors inside the subtree (including
    the entry root itself) become retained scaffolding.

    :raises HttpException: Unknown entry or an entry of a foreign tree.
    """
    entry = _get_trash_entry(user, entry_id, require_owner=True)
    try:
        return mark_subtree_for_deletion(user, entry, deletion_mode=DeletionMode.PURGE)
    except FsNode.DoesNotExist as exc:
        raise exceptions.FsNodeNotFoundError(
            detail=f'Can not access trash entry "{entry_id}" - no such entry',
        ) from exc


def empty_trash(user: User) -> list[FsNodeDeletionJob]:
    """
    Purge every trash entry of the user's own tree.

    Creates one deletion job per entry. Entries nested inside other entries
    are protected by the marking algorithm and are handled by their own jobs;
    the reaper cleans up the scaffolding afterwards. Entries the user trashed
    inside foreign trees are never purged here: their owner decides.
    """
    jobs: list[FsNodeDeletionJob] = []
    # Materialize the entry list first: purging mutates the structure. The
    # per-entry owner-scoped fetch below skips entries the user trashed in
    # foreign trees: their owner decides when they are purged.
    entry_ids = list(get_trash_roots(user).values_list("pk", flat=True))
    for entry_id in entry_ids:
        try:
            entry = FsNode.trash.get(pk=entry_id, owner=user)
        except FsNode.DoesNotExist:
            continue
        try:
            jobs.append(mark_subtree_for_deletion(user, entry, deletion_mode=DeletionMode.PURGE))
        except FsNode.DoesNotExist:
            # Already tombstoned by a previous job of this operation.
            continue
    return jobs


def enqueue_expired_trash_purges(current_time: datetime | None = None) -> int:
    """
    Create purge jobs for trash entries whose TTL has expired.

    Runs periodically (deletion worker sweep or the ``purge_expired_trash``
    command). Nested entries are protected by the marking algorithm and
    expire on their own schedule.

    :return: Number of created deletion jobs.
    """
    current_time = current_time or now()
    created = 0
    expired = get_trash_roots().filter(trash_purge_after__lte=current_time)
    for entry_id in list(expired.values_list("pk", flat=True)):
        try:
            entry = FsNode.trash.get(pk=entry_id)
        except FsNode.DoesNotExist:
            continue
        try:
            mark_subtree_for_deletion(entry.owner, entry, deletion_mode=DeletionMode.PURGE)
        except FsNode.DoesNotExist:
            # Already tombstoned by a concurrent sweep or a nested purge.
            continue
        created += 1
    return created


def reap_trash_scaffolding(batch_size: int = 500) -> int:
    """
    Delete retained directories that no longer protect anything.

    A retained directory with no children is garbage scaffolding: its trashed
    descendants were restored or purged. Repeated passes clean multi-level
    chains bottom-up. Safe against races: while a trashed or tombstoned
    descendant exists, the directory is not childless.

    :return: Number of removed rows.
    """
    total = 0
    while True:
        retained_rows = list(
            FsNode.objects.filter(
                trash_retained_at__isnull=False,
                type=FsNode.TypeChoices.DIRECTORY,
            )
            .annotate(
                has_children=models.Exists(
                    FsNode.objects.filter(parent_id=models.OuterRef("pk"))
                )
            )
            .filter(has_children=False)
            .order_by("pk")
            .values("pk", "owner_id")[:batch_size]
        )
        if not retained_rows:
            break
        retained_ids = [row["pk"] for row in retained_rows]
        owner_of = {row["pk"]: row["owner_id"] for row in retained_rows}
        deleted_in_pass = 0
        reaped_by_owner: dict[int, int] = {}
        try:
            deleted_in_pass, _ = FsNode.objects.filter(pk__in=retained_ids).delete()
            if deleted_in_pass == len(retained_ids):
                # The bulk delete is all-or-nothing, so a full count means every
                # candidate was released with it. A short count means the rows
                # were already removed elsewhere; releasing for them anyway
                # would double-count node slots against the quota.
                for pk in retained_ids:
                    owner_id = owner_of[pk]
                    reaped_by_owner[owner_id] = reaped_by_owner.get(owner_id, 0) + 1
            total += deleted_in_pass
        except ProtectedError:
            # An archive manifest still references one of the rows; delete
            # the unprotected ones one by one and retry the rest later.
            for retained_id in retained_ids:
                try:
                    FsNode.objects.filter(pk=retained_id).delete()
                    deleted_in_pass += 1
                    total += 1
                    owner_id = owner_of[retained_id]
                    reaped_by_owner[owner_id] = reaped_by_owner.get(owner_id, 0) + 1
                except ProtectedError:
                    continue
        # Quota: retained scaffolding counts towards ``max_nodes``, so the
        # reaped directories return their slots.
        for owner_id, count in reaped_by_owner.items():
            quota_services.release_nodes(owner_id, count)
        if deleted_in_pass == 0:
            # Every candidate is protected; further passes would loop forever.
            break
    return total
