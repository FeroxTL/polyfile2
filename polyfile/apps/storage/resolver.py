"""Boundary resolution for personal sharing links (symlinks).

Every mutation and listing that receives a node id from the client goes
through this module:

- :func:`resolve_node` answers "may I act on this node itself" — an alias
  stays an alias (renaming/deleting the link never touches the target).
- :func:`resolve_write_dir` answers "where do bytes actually go" — an alias
  dereferences to its ``link_target`` and the effective owner/storage is the
  target owner's.
- :func:`resolve_path_with_links` walks a path across the alias boundary for
  listings; authorization is enforced afterwards via
  :func:`node_access.get_node_access`.
"""

import uuid
from dataclasses import dataclass
from pathlib import PurePosixPath

from polyfile.apps.accounts.models import User
from polyfile.apps.storage.models import FsNode, NodeAccessGrant
from polyfile.apps.storage.node_access import NodeAccess, get_node_access
from polyfile.core import exceptions


def load_active_node(node_id: uuid.UUID) -> FsNode:
    """Load an active node by UUID without owner scoping (404-safe)."""
    try:
        return FsNode.active.get(id=node_id)
    except FsNode.DoesNotExist as exc:
        raise exceptions.FsNodeNotFoundError(
            detail=f'Can not access node "{node_id}" - no such file or directory',
        ) from exc


def is_symlink_target_valid(target: FsNode | None) -> bool:
    """Return True when ``target`` can be listed or followed as a link target.

    Single source of truth for the alias usability predicate: deref, listings
    and the schema's ``link_state`` must not drift apart on new invalidating
    states (trash scaffolding, tombstones).
    """
    return (
        target is not None
        and target.deleted_at is None
        and target.trashed_at is None
        and target.trash_retained_at is None
        and target.is_directory
        and not target.is_symlink
    )


def deref_link(alias: FsNode) -> FsNode:
    """Return the active directory a symlink points to."""
    target = alias.link_target
    if not is_symlink_target_valid(target):
        raise exceptions.FsNodeNotFoundError(
            detail=f'The shared folder link "{alias.name}" is not available',
        )
    return target


def ensure_can_write(access: NodeAccess | None) -> None:
    """Require the editor grant role for a foreign node."""
    if access is not None and access.role != NodeAccessGrant.Role.EDITOR:
        raise exceptions.PermissionDenied(
            detail="You do not have permission to modify this directory",
        )


def resolve_node(
        user: User,
        node_id: uuid.UUID,
) -> tuple[FsNode, NodeAccess | None]:
    """Resolve a node for operations on the node itself.

    Own nodes (aliases included) resolve as-is; foreign nodes require a
    grant, which is returned so callers can enforce the role.

    :raises FsNodeNotFoundError: Unknown node or no grant for the actor.
    """
    node = load_active_node(node_id)
    if node.owner_id == user.pk:
        return node, None
    return node, get_node_access(user, node.pk)


def resolve_write_dir(
        user: User,
        parent_id: uuid.UUID | None,
) -> tuple[User, FsNode | None, NodeAccess | None]:
    """Resolve the physical directory to write into.

    An alias parent dereferences to its ``link_target``; the effective owner
    (and therefore quota/storage) is the target owner's. A foreign directory
    requires an editor grant.

    :return: ``(owner, directory, access)``; ``directory`` is ``None`` for the
        caller's virtual root.
    :raises FsNodeNotFoundError: Unknown node, no grant or a broken link.
    :raises FsNodeIsNotADirectoryError: The parent is a file.
    :raises PermissionDenied: A viewer grant on the parent directory.
    """
    if parent_id is None:
        return user, None, None

    node = load_active_node(parent_id)
    if node.owner_id == user.pk:
        if node.is_symlink:
            target = deref_link(node)
            access = get_node_access(user, target.pk)
            ensure_can_write(access)
            return target.owner, target, access
        if not node.is_directory:
            raise exceptions.FsNodeIsNotADirectoryError(
                detail=f'"{node.name}" is not a directory',
            )
        return user, node, None

    if not node.is_directory:
        raise exceptions.FsNodeIsNotADirectoryError(
            detail=f'"{node.name}" is not a directory',
        )
    access = get_node_access(user, node.pk)
    ensure_can_write(access)
    return node.owner, node, access


@dataclass(frozen=True)
class PathResolution:
    """Result of :func:`resolve_path_with_links`."""

    # The final node, or ``None`` for the caller's virtual root.
    node: FsNode | None
    # Own-tree ancestors of ``node`` (empty for "/" and for the alias itself).
    own_ancestors: list[FsNode]
    # The symlink the walk crossed into a foreign tree, if any.
    alias: FsNode | None


def resolve_path_with_links(
        user: User,
        path: PurePosixPath,
) -> PathResolution:
    """Walk a path in the user's tree, crossing symlinks when needed.

    The walk is owner-scoped first; when a segment does not resolve and the
    deepest resolved node is an active symlink, the walk continues inside the
    link target's tree. Authorization for the foreign part is deliberately
    left to the caller (:func:`get_node_access`) so listings can reuse the
    grant context.
    """
    segments = path.parts[1:] if path.is_absolute() else path.parts
    if not segments:
        return PathResolution(node=None, own_ancestors=[], alias=None)

    chain: list[FsNode] = []
    node: FsNode | None = None
    for name in segments:
        lookup = {"owner": user, "name": name}
        if node is None:
            lookup["parent__isnull"] = True
        else:
            lookup["parent"] = node
        try:
            node = FsNode.active.get(**lookup)
        except FsNode.DoesNotExist:
            boundary = chain[-1] if chain else None
            if boundary is None or not boundary.is_symlink:
                raise
            target = deref_link(boundary)
            current = target
            for rest in segments[len(chain):]:
                current = FsNode.active.get(
                    owner_id=target.owner_id,
                    parent=current,
                    name=rest,
                )
            return PathResolution(
                node=current,
                own_ancestors=chain[:-1],
                alias=boundary,
            )
        chain.append(node)

    return PathResolution(
        node=node,
        own_ancestors=chain[:-1],
        alias=None,
    )
