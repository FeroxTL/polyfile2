import hashlib
import logging
import uuid
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import PurePosixPath

import magic
import marshmallow
from django.core.exceptions import MultipleObjectsReturned
from django.core.files import File
from django.db import IntegrityError, models, transaction
from django.db.models import Q
from django.utils.timezone import now
from django_cte import CTE, with_cte

from polyfile.apps.accounts.models import User
from polyfile.apps.quota import services as quota_services
from polyfile.apps.share.models import SharedNode
from polyfile.apps.storage import pagination, resolver
from polyfile.apps.storage.archive import cancel_archive_jobs_for_subtree
from polyfile.apps.storage.managers import (
    get_fs_node_ancestors,
    resolve_fs_node_path,
)
from polyfile.apps.storage.models import (
    FsNode,
    FsNodeDeletionJob,
    NodeAccessGrant,
    TempUpload,
    UserFsNodeFavorite,
)
from polyfile.apps.storage.naming import (
    next_free_name,
    suggest_numbered_name,
)
from polyfile.apps.storage.node_access import (
    _OWNER_ROLE,
    NodeAccess,
    get_many_node_access,
    get_node_access,
    visible_children,
)
from polyfile.apps.storage.resolver import (
    ensure_can_write,
    resolve_node,
    resolve_write_dir,
)
from polyfile.apps.storage.schemas import get_fs_node_name_validator
from polyfile.core import exceptions

logger = logging.getLogger(__name__)


class DeletionMode:
    """Marking modes for :func:`mark_subtree_for_deletion`."""
    PERMANENT = "permanent"
    PURGE = "purge"


def get_md5_sum(file: File) -> str:
    """Get md5 hash of file."""
    hash_md5 = hashlib.md5()
    file.seek(0)
    for chunk in iter(lambda: file.read(4096), b""):
        hash_md5.update(chunk)
    return hash_md5.hexdigest()


# noinspection PyBroadException
def get_mime_type(file: File) -> str:
    """Get mimetype of file."""
    file.seek(0)
    try:
        return magic.from_buffer(file.read(2048), mime=True)
    except Exception:
        logger.exception("Failed to determine the file's MIME type via 'magic'.")
        return ""


@dataclass
class FsNodeWithChildren:
    current: FsNode | None
    children: Iterable[FsNode]
    ancestors: Iterable[FsNode] = ()
    next_cursor: str | None = None
    access: NodeAccess | None = None


def _paginate_children(
        children: models.QuerySet,
        *,
        user: User,
        fs_node: FsNode,
        limit: int,
        cursor: str | None,
        sort: str,
        order: str,
        cursor_context: str | None,
) -> tuple[list[FsNode], str | None]:
    """Return one page of children and the cursor of the next page."""
    context = cursor_context or f"user:{user.pk}"
    return pagination.paginate_children(
        children.select_related("share"),
        limit=limit,
        cursor=cursor,
        sort=sort,
        order=order,
        context_key=f"{context}|node:{fs_node.pk or 'root'}",
    )


def _attach_listing_access(user: User, children: list[FsNode]) -> None:
    """Tag one page of listing rows with the actor's effective access.

    ``get_many_node_access()`` resolves a whole page from a single grant query,
    which is what makes per-row capabilities cheap enough to expose in listings.
    A row without a resolved payload keeps no attribute at all and the item schema
    then renders ``access: null`` for it, exactly like before this existed.
    """

    access_map = get_many_node_access(actor=user, children=children)
    for node in children:
        access = access_map.get(node.pk)
        if access is not None:
            node._fs_node_access = access


@dataclass(frozen=True)
class _AliasListing:
    """Resolved listing state for a symlink used as the listed node itself."""

    access: NodeAccess | None
    owner: User  # children pagination is scoped to this owner
    children: models.QuerySet


def _alias_listing(
        user: User,
        alias: FsNode,
        ancestors: tuple[FsNode, ...],
) -> _AliasListing:
    """Resolve what listing an alias node (as the current node) looks like.

    Children and pagination scope come from the link target; ``access`` only
    exists when :func:`resolver.is_symlink_target_valid` accepts the target,
    so a broken target never escalates to the recipient's owner view. Both
    listing entry points (path and UUID) share this helper - they used to carry
    their own copies of the target-validity predicate.
    """
    if not resolver.is_symlink_target_valid(alias.link_target):
        return _AliasListing(access=None, owner=user, children=FsNode.active.none())
    target = alias.link_target
    target_access = get_node_access(user, target.pk)
    return _AliasListing(
        access=NodeAccess(
            actor=user,
            node=alias,
            role=target_access.role,
            grants=target_access.grants,
            access_root_id=target.pk,
            ancestors=ancestors,
        ),
        owner=target.owner,
        children=visible_children(target.owner, target),
    )


def get_fs_node_with_children(
        user: User,
        path: PurePosixPath,
        parent_fs_node: FsNode | None = None,
        *,
        limit: int = pagination.DEFAULT_LIMIT,
        cursor: str | None = None,
        sort: str = pagination.DEFAULT_SORT,
        order: str = pagination.DEFAULT_ORDER,
        cursor_context: str | None = None,
        resolve_children_access: bool = True,
) -> FsNodeWithChildren:
    """
    Retrieve FsNode (file/directory) by path and one page of its children.

    :param user: directory owner.
    :param path: listed path.
    :param parent_fs_node: parent node.
    :param limit: page size (1..MAX_LIMIT).
    :param cursor: opaque cursor of the previous page.
    :param sort: listing sort field.
    :param order: listing sort direction.
    :param cursor_context: cursor scope override; defaults to the owner ID.
    :param resolve_children_access: attach per-row ``access`` payloads to children (off for public share listings).
    :raises HttpException: most of the errors.
    :return FsNodeWithChildren: current FsNode, child page and the next cursor.
    """
    try:
        if parent_fs_node is not None:
            # Public share listing walks inside the share root only.
            fs_node, ancestors = resolve_fs_node_path(
                user=user,
                path=path,
                parent_fs_node=parent_fs_node,
            )
            crossed_alias = None
        else:
            resolution = resolver.resolve_path_with_links(user=user, path=path)
            fs_node = resolution.node
            ancestors = resolution.own_ancestors
            crossed_alias = resolution.alias
    except (FsNode.DoesNotExist, MultipleObjectsReturned):
        raise exceptions.FsNodeNotFoundError(
            detail=f'Can not access "{path}" - no such file or directory',
        )

    access = None
    if fs_node is None:
        # Make fs_node fake root user directory
        owner = user
        fs_node = FsNode(
            name='',
            type=FsNode.TypeChoices.DIRECTORY,
            storage=None,
            storage_id=None,
            owner=owner,
            created_at=owner.date_joined,
            modified_at=owner.date_joined,
        )
        # The virtual root has no identity: it does not exist in the database.
        fs_node.pk = None
        ancestors = []
        # Return all root nodes
        fs_node_children = FsNode.active.filter(owner=owner, parent__isnull=True)
    elif fs_node.is_symlink:
        # The current node is the alias itself: children come from the target.
        ancestors = list(ancestors)
        alias_listing = _alias_listing(
            user=user, alias=fs_node, ancestors=tuple(ancestors),
        )
        access = alias_listing.access
        owner = alias_listing.owner
        fs_node_children = alias_listing.children
    else:
        owner = fs_node.owner
        if parent_fs_node is not None and fs_node.pk == parent_fs_node.pk:
            # Never leak the share root's parent identity through the public API.
            fs_node.parent_id = None

        if fs_node.is_file:
            # File node can not have child nodes, so make them empty
            fs_node_children = FsNode.active.none()
        else:
            assert fs_node.is_directory
            fs_node_children = visible_children(owner, fs_node)

        if crossed_alias is not None:
            # The walk crossed into the link target's tree: authorize via the
            # grant chain there, then show the alias in the breadcrumbs. The
            # link target itself is represented by the alias, not twice.
            access = get_node_access(user, fs_node.pk)
            below_target = list(access.ancestors)
            if below_target and below_target[0].pk == crossed_alias.link_target_id:
                below_target = below_target[1:]
            ancestors = [*ancestors, crossed_alias, *below_target]
        elif fs_node.owner_id == user.pk:
            access = NodeAccess(
                actor=user,
                node=fs_node,
                role=_OWNER_ROLE,
                ancestors=tuple(ancestors),
            )
        else:
            access = get_node_access(user, fs_node.pk, ancestors=tuple(ancestors))

    children, next_cursor = _paginate_children(
        fs_node_children,
        user=owner,
        fs_node=fs_node,
        limit=limit,
        cursor=cursor,
        sort=sort,
        order=order,
        cursor_context=cursor_context,
    )

    if access is not None:
        fs_node._fs_node_access = access

    if resolve_children_access:
        _attach_listing_access(user=user, children=children)

    return FsNodeWithChildren(
        current=fs_node,
        children=children,
        ancestors=ancestors,
        next_cursor=next_cursor,
        access=access,
    )


def get_fs_node_with_children_by_id(
        user: User,
        node_id: uuid.UUID | None = None,
        *,
        limit: int = pagination.DEFAULT_LIMIT,
        cursor: str | None = None,
        sort: str = pagination.DEFAULT_SORT,
        order: str = pagination.DEFAULT_ORDER,
        cursor_context: str | None = None,
        resolve_children_access: bool = True,
) -> FsNodeWithChildren:
    """
    Retrieve FsNode (file/directory) by its UUID and one page of its children.

    :param user: directory owner.
    :param node_id: target node UUID; None means the virtual root.
    :param limit: page size (1..MAX_LIMIT).
    :param cursor: opaque cursor of the previous page.
    :param sort: listing sort field.
    :param order: listing sort direction.
    :param cursor_context: cursor scope override; defaults to the owner ID.
    :param resolve_children_access: attach per-row ``access`` payloads to children (off for public share listings).
    :raises HttpException: most of the errors.
    :return FsNodeWithChildren: current FsNode, ancestors, child page and the next cursor.
    """
    if node_id is None:
        return get_fs_node_with_children(
            user=user,
            path=PurePosixPath("/"),
            limit=limit,
            cursor=cursor,
            sort=sort,
            order=order,
            cursor_context=cursor_context,
        )

    try:
        loaded_node = FsNode.active.get(id=node_id)
    except FsNode.DoesNotExist as exc:
        raise exceptions.FsNodeNotFoundError(
            detail=f'Can not access node "{node_id}" - no such file or directory',
        ) from exc

    if loaded_node.owner_id == user.pk:
        fs_node = loaded_node
        # Ancestors are computed once and returned regardless of ``access``:
        # a broken alias has no access, but the path entry point still shows
        # its parent chain - breadcrumbs must not depend on target validity.
        listing_ancestors = tuple(get_fs_node_ancestors(user=user, node_id=fs_node.pk))
        if fs_node.is_symlink:
            alias_listing = _alias_listing(
                user=user, alias=fs_node, ancestors=listing_ancestors,
            )
            access = alias_listing.access
            children_owner = alias_listing.owner
            fs_node_children = alias_listing.children
        else:
            access = NodeAccess(
                actor=user,
                node=fs_node,
                role=_OWNER_ROLE,
                ancestors=listing_ancestors,
            )
            children_owner = fs_node.owner
            if fs_node.is_file:
                fs_node_children = FsNode.active.none()
            else:
                fs_node_children = visible_children(children_owner, fs_node)
    else:
        access = get_node_access(user, node_id)
        listing_ancestors = access.ancestors
        fs_node = access.node
        children_owner = fs_node.owner
        if fs_node.is_file:
            fs_node_children = FsNode.active.none()
        else:
            fs_node_children = visible_children(children_owner, fs_node)

    children, next_cursor = _paginate_children(
        fs_node_children,
        user=children_owner,
        fs_node=fs_node,
        limit=limit,
        cursor=cursor,
        sort=sort,
        order=order,
        cursor_context=cursor_context,
    )

    if access is not None and access.is_shared and access.node.pk == access.root_id:
        fs_node.parent_id = None
    fs_node._fs_node_access = access

    if resolve_children_access:
        _attach_listing_access(user=user, children=children)

    return FsNodeWithChildren(
        current=fs_node,
        children=children,
        ancestors=listing_ancestors,
        next_cursor=next_cursor,
        access=access,
    )


def _fs_node_exists_error(existing: FsNode) -> exceptions.FsNodeExistsError:
    """Build the API error describing an active sibling with the same name."""
    existing_kind = "Directory" if existing.is_directory else "File"
    return exceptions.FsNodeExistsError(
        detail=f'{existing_kind} named "{existing.name}" already exists',
        extra={
            "existing_node_id": str(existing.pk),
            "existing_type": existing.type,
            # Only the database knows every sibling, so a client-side guess
            # would be stale by construction; None means none is free.
            "suggested_name": suggest_numbered_name(
                existing.owner, existing.parent_id, existing.name,
            ),
        },
    )


def _get_active_sibling(
        owner: User,
        fs_node: FsNode,
        name: str,
) -> FsNode | None:
    """Return an active sibling of ``fs_node`` with ``name``, if any."""
    return (
        FsNode.active.filter(
            owner=owner,
            storage_id=fs_node.storage_id,
            parent_id=fs_node.parent_id,
            name=name,
        )
        .exclude(pk=fs_node.pk)
        .first()
    )


def create_fs_node(
        user: User,
        parent_id: uuid.UUID | None,
        name: str,
        fs_node_type: FsNode.TypeChoices,
        replace: bool = False,
) -> FsNode:
    """
    Create FsNode by parent UUID and name.

    :param user: FsNode owner.
    :param parent_id: target directory UUID; None means the virtual root.
    :param name: new node name (no path separators).
    :param fs_node_type: type of FSNode to be created.
    :param replace: reuse an existing file node with the same name instead of
        raising a conflict. Directories can never be replaced.
    :raises HttpException: most of the errors.
    :return: created or reused FSNode.
    """
    try:
        get_fs_node_name_validator()(name)
    except marshmallow.ValidationError as e:
        raise exceptions.InvalidFsNodeName(detail=', '.join(e.messages))

    owner, parent_fs_node, access = resolve_write_dir(user, parent_id)
    ensure_can_write(access)
    if owner.storage_id is None:
        raise exceptions.InvalidUserStorageError(
            detail="Your storage is not configured. Contact your administrator",
        )

    existing = FsNode.active.filter(
        name=name,
        owner=owner,
        parent=parent_fs_node,
    ).first()
    if existing is not None:
        if replace and fs_node_type == FsNode.TypeChoices.FILE and existing.is_file:
            # A successful replace of an existing file never grows the node
            # count, so it stays allowed even when the user is over the node
            # quota. Resolve the reuse case up front and skip the quota check.
            return existing
        # Any other existing node is a conflict (directories can never be
        # replaced). It never grows the tree, so no slot is consumed and the
        # 409 stays quota-independent.
        raise _fs_node_exists_error(existing)

    # Consume one node slot before creating; the atomic conditional UPDATE in
    # ``consume_nodes`` makes concurrent creates unable to overshoot the limit.
    quota_services.consume_nodes(owner, 1)
    try:
        fs_node, created = FsNode.active.get_or_create(
            name=name,
            owner=owner,
            parent=parent_fs_node,
            defaults={
                'type': fs_node_type,
                'storage_id': owner.storage_id,
            },
        )
    except IntegrityError:
        # A concurrent request created the node after our pre-check.
        quota_services.release_nodes(owner, 1)
        raise

    if not created:
        # Conflict (or a replace of a directory): the slot is returned.
        quota_services.release_nodes(owner, 1)
        raise _fs_node_exists_error(fs_node)
    return fs_node


def rename_fs_node(
        user: User,
        node_id: uuid.UUID,
        name: str,
) -> FsNode:
    """
    Rename an active FsNode (file/directory) without moving it.

    Only the leaf name changes: the UUID, parent, share links and the
    physical object key stay intact. The name is validated with the same
    rules as :func:`create_fs_node`, and an active sibling with the same
    name is rejected with ``FsNodeExistsError``.

    :param user: FsNode owner.
    :param node_id: UUID of the node to rename.
    :param name: new leaf name.
    :raises HttpException: most of the errors.
    :return: renamed FsNode.
    """
    try:
        get_fs_node_name_validator()(name)
    except marshmallow.ValidationError as e:
        raise exceptions.InvalidFsNodeName(detail=', '.join(e.messages))

    fs_node, access = resolve_node(user, node_id)
    ensure_can_write(access)
    # An alias stays an alias: renaming a link never renames the target.
    owner = fs_node.owner

    if fs_node.name == name:
        return fs_node

    previous_name = fs_node.name
    fs_node.name = name
    try:
        # The savepoint keeps a caught IntegrityError from poisoning an outer
        # transaction (Django tests wrap each test in one) and lets the
        # conflict lookup run afterwards.
        with transaction.atomic():
            fs_node.save(update_fields=("name",))
    except IntegrityError as exc:
        # The partial unique constraint is the final guard: a concurrent
        # create/rename may have created the sibling after our lookup.
        fs_node.name = previous_name
        conflict = _get_active_sibling(owner=owner, fs_node=fs_node, name=name)
        if conflict is not None:
            raise _fs_node_exists_error(conflict) from exc
        raise

    return fs_node


def _get_move_conflict(
        owner: User,
        fs_node: FsNode,
        parent_id: uuid.UUID | None,
) -> FsNode | None:
    """Return an active sibling with the node's name in ``parent_id``, if any."""
    return (
        FsNode.active.filter(
            owner=owner,
            storage_id=fs_node.storage_id,
            parent_id=parent_id,
            name=fs_node.name,
        )
        .exclude(pk=fs_node.pk)
        .first()
    )


def _move_within_owner(
        source: FsNode,
        dest_dir: FsNode | None,
        dest_parent_id: uuid.UUID | None,
) -> FsNode:
    """Move a node inside its owner's tree (existing move semantics)."""
    if dest_parent_id is not None and dest_parent_id == source.pk:
        raise exceptions.FsNodeMoveError(
            detail=f'Cannot move "{source.name}" into itself',
        )

    if dest_dir is not None:
        try:
            ancestors = get_fs_node_ancestors(user=source.owner, node_id=dest_dir.pk)
        except FsNode.DoesNotExist as exc:
            raise exceptions.FsNodeNotFoundError(
                detail=f'Can not access node "{dest_dir.pk}" - no such file or directory',
            ) from exc
        if any(ancestor.pk == source.pk for ancestor in ancestors):
            raise exceptions.FsNodeMoveError(
                detail=f'Cannot move "{source.name}" into its own subtree',
            )

    conflict = _get_move_conflict(owner=source.owner, fs_node=source, parent_id=dest_parent_id)
    if conflict is not None:
        raise _fs_node_exists_error(conflict)

    previous_parent_id = source.parent_id
    source.parent_id = dest_parent_id
    try:
        # The savepoint keeps a caught IntegrityError from poisoning an outer
        # transaction and lets the conflict lookup run afterwards.
        with transaction.atomic():
            source.save(update_fields=("parent",))
    except IntegrityError as exc:
        # The partial unique constraint is the final guard: a concurrent
        # create/move may have created the sibling after our lookup.
        source.parent_id = previous_parent_id
        conflict = _get_move_conflict(owner=source.owner, fs_node=source, parent_id=dest_parent_id)
        if conflict is not None:
            raise _fs_node_exists_error(conflict) from exc
        raise

    return source


def move_fs_node(
        user: User,
        node_id: uuid.UUID,
        parent_id: uuid.UUID | None,
) -> FsNode:
    """
    Move an active FsNode (file/directory) under a new parent directory.

    Only the parent changes: the UUID, type, leaf name, physical object key,
    public shares and the whole subtree stay intact. ``parent_id=None`` moves
    the node to the virtual root. Moving into the node itself or into its own
    subtree is rejected to keep the tree acyclic, and an active sibling with
    the same name in the destination is rejected with ``FsNodeExistsError``.

    A destination behind an alias dereferences to the link target, so moves
    inside a shared folder are ordinary same-owner moves. Moving across the
    alias boundary (different owners) transfers the subtree to the other
    owner without moving any bytes; a shared folder link itself can never be
    moved into a shared folder.

    :param user: FsNode owner.
    :param node_id: UUID of the node to move.
    :param parent_id: destination directory UUID; None means the virtual root.
    :raises HttpException: most of the errors.
    :return: moved FsNode.
    """
    source, access = resolve_node(user, node_id)
    ensure_can_write(access)

    dest_owner, dest_dir, dest_access = resolve_write_dir(user, parent_id)
    ensure_can_write(dest_access)

    dest_parent_id = dest_dir.pk if dest_dir is not None else None

    if source.is_symlink and dest_owner.pk != user.pk:
        raise exceptions.FsNodeMoveError(
            detail=f'Cannot move the shared folder link "{source.name}" into a shared folder',
        )

    if source.parent_id == dest_parent_id:
        return source

    if source.owner_id == dest_owner.pk:
        return _move_within_owner(source, dest_dir, dest_parent_id)
    return transfer_subtree(source, dest_dir, dest_owner)


def _detach_rows_kept_by_owner(
        rows: list[dict],
        owner: User,
) -> list[uuid.UUID]:
    """Detach the rows a cross-owner move must not carry.

    Only live data changes hands. Trash entries, rows mid permanent deletion
    and retained scaffolding are re-attached to the virtual root of their own
    tree (``parent = NULL``): their ``owner``, ``trashed_by`` and the deletion
    job stay valid, and a trash entry never changes hands. The top-most
    non-live ancestor of a cluster is detached, so no childless scaffolding
    is left behind inside the transferred tree.

    Shared folder links are lifted to ``owner``'s root under a free name: a
    link may only live in a tree whose user holds the grant, so it can never
    travel to another owner.

    :param rows: Subtree rows as ``pk``/``parent_id``/``name``/``type`` plus
        the trash and tombstone timestamps.
    :param owner: Owner of the source tree (all rows belong to one owner).
    :return: Ids of the rows that actually change owner.
    """
    parent_of = {row["pk"]: row["parent_id"] for row in rows}
    non_live = {
        row["pk"]: (
            row["trashed_at"] is not None
            or row["deleted_at"] is not None
            or row["trash_retained_at"] is not None
        )
        for row in rows
    }

    children_of: defaultdict[uuid.UUID, list[uuid.UUID]] = defaultdict(list)
    for node_id, parent_id in parent_of.items():
        if parent_id in parent_of:
            children_of[parent_id].append(node_id)

    detached_ids: set[uuid.UUID] = set()
    roots = [
        node_id for node_id, is_non_live in non_live.items()
        if is_non_live and not non_live.get(parent_of[node_id], False)
    ]
    stack = list(roots)
    while stack:
        node_id = stack.pop()
        if node_id in detached_ids:
            continue
        detached_ids.add(node_id)
        stack.extend(children_of.get(node_id, ()))

    if roots:
        FsNode.objects.filter(pk__in=roots).update(parent=None)

    for row in rows:
        if row["type"] != FsNode.TypeChoices.SYMLINK or row["pk"] in detached_ids:
            continue
        FsNode.objects.filter(pk=row["pk"]).update(
            parent=None,
            name=next_free_name(owner, None, row["name"]),
        )
        detached_ids.add(row["pk"])

    return [row["pk"] for row in rows if row["pk"] not in detached_ids]


def transfer_subtree(
        source: FsNode,
        dest_dir: FsNode | None,
        dest_owner: User,
) -> FsNode:
    """
    Move a subtree across owners.

    The live rows (and their storage objects) stay in place: only ``owner``
    and the quota counters change. Public shares inside the subtree are
    revoked, favorites, personal grants and upload sessions on its nodes are
    torn down. Nothing blocks the move: trash entries, rows mid permanent
    deletion and shared folder links are first detached to the root of their
    own tree (see :func:`_detach_rows_kept_by_owner`), so only live data
    changes hands. A detached trash entry keeps its owner and ``trashed_by``
    but restores at the root instead of its old (transferred) location.

    :param source: Active subtree root owned by another user.
    :param dest_dir: Destination directory owned by ``dest_owner`` (``None``
        for the virtual root).
    :param dest_owner: The user who receives the live subtree.
    :raises FsNodeMoveError: A name conflict in the destination.
    :return: The transferred source node (refreshed).
    """
    source_owner = source.owner
    dest_parent_id = dest_dir.pk if dest_dir is not None else None

    with transaction.atomic():
        cte = CTE.recursive(
            lambda cte: FsNode.objects.filter(pk=source.pk)
            .values("pk")
            .union(
                cte.join(FsNode, parent_id=cte.col.pk).values("pk"),
                all=True,
            )
        )
        rows = list(
            with_cte(
                cte,
                select=cte.join(FsNode, pk=cte.col.pk).values(
                    "pk",
                    "parent_id",
                    "name",
                    "type",
                    "trashed_at",
                    "deleted_at",
                    "trash_retained_at",
                ),
            )
        )
        transferred_ids = _detach_rows_kept_by_owner(rows, source_owner)
        subtree = FsNode.objects.filter(pk__in=transferred_ids)

        conflict = FsNode.active.filter(
            owner=dest_owner,
            parent_id=dest_parent_id,
            name=source.name,
        ).exclude(pk=source.pk).first()
        if conflict is not None:
            raise _fs_node_exists_error(conflict)

        totals = subtree.aggregate(
            total_bytes=models.Sum("size"),
            total_nodes=models.Count("pk"),
        )
        total_bytes = totals["total_bytes"] or 0
        total_nodes = totals["total_nodes"] or 0

        # Reserve on the destination first: a full quota rolls the whole
        # transfer back before anything is released on the source side.
        quota_services.consume_bytes(dest_owner, total_bytes)
        quota_services.consume_nodes(dest_owner, total_nodes)
        # Every row but the source keeps its parent inside the subtree, so only
        # its owner changes. The source is still a root node when it is moved
        # out of another user's root: changing its owner alone would make it
        # collide with a same-named root node of the destination owner (root
        # names are unique per owner), so parent and owner change together.
        subtree.exclude(pk=source.pk).update(owner=dest_owner)
        quota_services.release_usage(
            source_owner, bytes_delta=total_bytes, nodes_delta=total_nodes,
        )
        source.parent_id = dest_parent_id
        source.owner = dest_owner
        try:
            # The savepoint maps a concurrent sibling insert to a clean 409.
            with transaction.atomic():
                source.save(update_fields=("parent", "owner"))
        except IntegrityError as exc:
            conflict = FsNode.active.filter(
                owner=dest_owner,
                parent_id=dest_parent_id,
                name=source.name,
            ).exclude(pk=source.pk).first()
            if conflict is not None:
                raise _fs_node_exists_error(conflict) from exc
            raise

        # Public shares inside the subtree die with the transfer.
        SharedNode.objects.filter(
            root_fs_node_id__in=transferred_ids, revoked_at__isnull=True,
        ).update(revoked_at=now())
        UserFsNodeFavorite.objects.filter(fs_node_id__in=transferred_ids).delete()
        # Personal grants on the transferred nodes are gone; the recipients'
        # aliases are removed with them.
        alias_ids = list(
            FsNode.objects.filter(link_target_id__in=transferred_ids)
            .values_list("pk", flat=True)
        )
        NodeAccessGrant.objects.filter(link_node_id__in=alias_ids).update(
            link_node=None,
            updated_at=now(),
        )
        FsNode.objects.filter(pk__in=alias_ids).delete()
        NodeAccessGrant.objects.filter(node_id__in=transferred_ids).delete()
        # Cancel archive jobs and temp uploads of the transferred nodes.
        cancel_archive_jobs_for_subtree(transferred_ids)
        TempUpload.objects.filter(fs_node_id__in=transferred_ids).delete()

    source.refresh_from_db()
    return source


def mark_subtree_for_deletion(
        user: User,
        fs_node: FsNode,
        deletion_mode: str,
) -> FsNodeDeletionJob:
    """
    Tombstone the subtree of ``fs_node`` and schedule its physical removal.

    Single marking algorithm shared by permanent deletion (from the file
    manager) and trash purging:

    - ``protected`` nodes survive: already tombstoned (``deleted_at``),
      retained scaffolding (``trash_retained_at``) and trash entries of a
      foreign batch (permanent mode: any trashed node).
    - Their ancestors inside the subtree become retained scaffolding
      (``trash_retained_at``) and lose their trash flags.
    - Everything else is tombstoned (``deleted_at`` + ``deletion_job``).

    :param user: Subtree owner.
    :param fs_node: Subtree root: an active node for permanent deletion or a
        trash entry root for purging.
    :param deletion_mode: ``permanent`` or ``purge``.
    :return: The created ``FsNodeDeletionJob``.
    :raises ValueError: On an unknown deletion mode.
    :raises FsNode.DoesNotExist: If the root no longer matches the mode's state.
    """
    if deletion_mode not in (DeletionMode.PERMANENT, DeletionMode.PURGE):
        raise ValueError(f"Unknown deletion mode: {deletion_mode}")

    with transaction.atomic():
        job = FsNodeDeletionJob.objects.create(
            owner=user,
            root_node_uuid=fs_node.pk,
            root_node_name=fs_node.name,
            status=FsNodeDeletionJob.Status.PENDING,
        )

        # Lock the root row before anything else: under READ COMMITTED each
        # statement sees a fresh snapshot, so an unlocked exists() check does
        # not serialise a concurrent restore/purge between it and the tombstone.
        if deletion_mode == DeletionMode.PERMANENT:
            locked_root = FsNode.active.select_for_update().filter(pk=fs_node.pk, owner=user).first()
        else:
            locked_root = FsNode.trash.select_for_update().filter(pk=fs_node.pk, owner=user).first()
        if locked_root is None:
            # The root was changed concurrently (trashed, purged or restored).
            raise FsNode.DoesNotExist(
                f'Node "{fs_node.pk}" no longer matches the "{deletion_mode}" deletion mode'
            )

        # Get all descendants via CTE-like approach using recursion.
        cte = CTE.recursive(
            lambda cte: FsNode.objects.filter(pk=fs_node.pk, owner=user)
            .values("pk", "parent_id")
            .union(
                cte.join(FsNode, parent_id=cte.col.pk).values("pk", "parent_id"),
                all=True,
            )
        )
        rows = with_cte(cte, select=cte.join(FsNode, pk=cte.col.pk).values("pk", "parent_id"))
        subtree_ids = [row["pk"] for row in rows]
        parent_of = {row["pk"]: row["parent_id"] for row in rows}

        if subtree_ids:
            subtree = FsNode.objects.filter(pk__in=subtree_ids)
            protected_filter = Q(deleted_at__isnull=False) | Q(trash_retained_at__isnull=False)
            if deletion_mode == DeletionMode.PERMANENT:
                protected_filter |= Q(trashed_at__isnull=False)
            else:
                protected_filter |= Q(trashed_at__isnull=False) & ~Q(trash_batch_id=fs_node.trash_batch_id)

            protected_ids = set(
                subtree.filter(protected_filter).values_list("pk", flat=True)
            )
            # Ancestors of protected nodes inside the subtree become retained
            # scaffolding. The parent map only contains subtree rows, so the
            # walk naturally stops at the subtree root.
            ancestors: set = set()
            for protected_id in protected_ids:
                current = parent_of.get(protected_id)
                while current is not None and current in parent_of:
                    ancestors.add(current)
                    current = parent_of[current]
            retained_ids = ancestors - protected_ids
            doomed_ids = set(subtree_ids) - protected_ids - ancestors

            # Shared folder links never enter deletion batches: they carry no
            # data and must stay out of the trash. Delete them at once and
            # mark their grants as left (the recipient removed the link).
            alias_ids = set(
                FsNode.objects.filter(
                    pk__in=subtree_ids, type=FsNode.TypeChoices.SYMLINK,
                ).values_list("pk", flat=True)
            )
            if alias_ids:
                retained_ids -= alias_ids
                doomed_ids -= alias_ids
                NodeAccessGrant.objects.filter(link_node_id__in=alias_ids).update(
                    state=NodeAccessGrant.State.LEFT,
                    link_node=None,
                    updated_at=now(),
                )
                FsNode.objects.filter(pk__in=alias_ids).delete()

            if retained_ids:
                # Retained scaffolding must never keep trash flags: a purged
                # entry disappears from the trash immediately and un-revealing
                # it later yields a plain active (empty) directory.
                FsNode.objects.filter(pk__in=retained_ids).update(
                    trash_retained_at=now(),
                    trashed_at=None,
                    trash_batch_id=None,
                    trash_purge_after=None,
                )

            if doomed_ids:
                FsNode.objects.filter(pk__in=doomed_ids).update(
                    deleted_at=now(),
                    deletion_job=job,
                )

            # A deleted root invalidates its archive: release the manifest
            # before tombstoning the nodes so the deletion worker can proceed.
            cancel_archive_jobs_for_subtree(subtree_ids)
            # Revoke shares
            SharedNode.objects.filter(root_fs_node_id__in=subtree_ids, revoked_at__isnull=True).update(
                revoked_at=now(),
            )
            # Cancel temp uploads
            TempUpload.objects.filter(fs_node_id__in=subtree_ids).delete()

        job.total_nodes = len(doomed_ids)
        job.save(update_fields=("total_nodes",))
        return job


def remove_fs_node(user: User, node_id: uuid.UUID) -> FsNodeDeletionJob:
    """
    Permanently remove FsNode (file/directory) by its UUID.

    Uses asynchronous deletion: marks subtree as deleted (tombstone) and schedules
    a background job for physical removal. Trashed nodes survive (trash entries
    are protected; their ancestors become retained scaffolding).

    Permanent deletion is reserved for the tree owner: a recipient deletes
    through the trash instead. Foreign nodes answer 404 (IDOR-safe).
    """
    fs_node = resolver.load_active_node(node_id)
    if fs_node.owner_id != user.pk:
        raise exceptions.FsNodeNotFoundError(
            detail=f'Can not access node "{node_id}" - no such file or directory',
        )
    if fs_node.is_symlink:
        # A link is removed (trash), never permanently deleted: the target
        # belongs to another user.
        raise exceptions.BadRequest(
            detail="Shared folder links can not be deleted permanently",
        )

    try:
        return mark_subtree_for_deletion(user, fs_node, deletion_mode=DeletionMode.PERMANENT)
    except FsNode.DoesNotExist as exc:
        raise exceptions.FsNodeNotFoundError(
            detail=f'Can not access node "{node_id}" - no such file or directory',
        ) from exc
