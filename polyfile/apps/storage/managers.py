import uuid
from pathlib import PurePosixPath

from django.contrib.auth.base_user import AbstractBaseUser

from polyfile.apps.storage.models import FsNode


def resolve_fs_node_path(
        user: AbstractBaseUser,
        path: PurePosixPath,
        parent_fs_node: FsNode | None = None,
) -> tuple[FsNode | None, list[FsNode]]:
    """
    Resolve a node by walking its path segments from a parent (or the root).

    Each step is a single indexed lookup on ``(owner, parent, name)``, so the
    cost is O(depth) instead of a recursive CTE over the whole tree. The walk
    already visits every ancestor, so they are returned together with the node.

    :param user: The AbstractBaseUser instance of the FsNode owner.
    :param path: The PurePosixPath to search for.
    :param parent_fs_node: Optional FsNode. If provided, the search starts at
                           its direct children (path is then relative to it).
    :return: A tuple of the resolved node (or ``parent_fs_node`` for "/") and
             its ancestors ordered from the top of the resolved subtree to the
             parent. The node itself is never included.
    :raises FsNode.DoesNotExist: If any segment does not resolve to a node.
    """
    if path == PurePosixPath('/'):
        return parent_fs_node, []

    chain: list[FsNode] = []
    node = parent_fs_node
    if node is not None:
        # The walk starts at the subtree root (e.g. a public share root), so
        # nothing above it may leak into the ancestor chain.
        chain.append(node)

    for name in path.parts[1:] if path.is_absolute() else path.parts:
        lookup = {"owner": user, "name": name}
        if node is None:
            lookup["parent__isnull"] = True
        else:
            lookup["parent"] = node
        node = FsNode.active.get(**lookup)
        chain.append(node)

    return node, chain[:-1]


def get_fs_node_by_path_name(
        user: AbstractBaseUser,
        path: PurePosixPath,
        parent_fs_node: FsNode | None = None,
) -> FsNode | None:
    """
    Resolve a node by walking its path segments from a parent (or the root).

    Prefer :func:`resolve_fs_node_path` when the ancestors are needed as well:
    it returns them without an additional query per level.

    :param user: The AbstractBaseUser instance of the FsNode owner.
    :param path: The PurePosixPath to search for.
    :param parent_fs_node: Optional FsNode. If provided, the search starts at
                           its direct children (path is then relative to it).
    :return: The FsNode instance if found, otherwise the parent (for "/").
    :raises FsNode.DoesNotExist: If any segment does not resolve to a node.
    """
    node, _ = resolve_fs_node_path(
        user=user,
        path=path,
        parent_fs_node=parent_fs_node,
    )
    return node


def get_fs_node_ancestors(
        user: AbstractBaseUser,
        node_id: uuid.UUID,
        stop_at: uuid.UUID | None = None,
) -> list[FsNode] | None:
    """
    Retrieve the ancestors of a node, ordered from the (sub)root to its parent.

    The parent chain is walked with one primary-key lookup per level. A
    recursive CTE was used previously, but without table statistics SQLite
    preferred the low-selectivity ``owner_id`` index on every recursion step
    and the cost grew with the user's tree size rather than the path depth.

    When ``stop_at`` is given, the result is clipped to that subtree boundary:
    it starts at the ``stop_at`` node and never exposes nodes above it (public
    share scoping). ``stop_at`` itself is included, the node itself never is.

    :param user: Node owner (defense-in-depth scoping).
    :param node_id: The UUID of the node to find ancestors for.
    :param stop_at: Optional subtree boundary (e.g. a share root UUID).
    :return: List of ancestor FsNode objects (only ``id``/``name``/``parent``
             are loaded), or None when ``stop_at`` is not on the parent chain,
             which means the node lies outside the allowed subtree.
    :raises FsNode.DoesNotExist: If the node does not exist or is not active.
    """
    node = (
        FsNode.active.filter(id=node_id, owner=user)
        .only("id", "name", "parent_id")
        .first()
    )
    if node is None:
        raise FsNode.DoesNotExist

    ancestors: list[FsNode] = []
    # Guard against a corrupted parent chain; a cycle must not hang a request.
    seen = {node.pk}
    parent_id = node.parent_id
    while parent_id is not None and parent_id not in seen:
        parent = (
            FsNode.active.filter(id=parent_id, owner=user)
            .only("id", "name", "parent_id")
            .first()
        )
        if parent is None:
            # A missing/inactive ancestor prunes the chain, just like the
            # former CTE did when a tombstoned node failed the join.
            break
        seen.add(parent.pk)
        ancestors.append(parent)
        parent_id = parent.parent_id

    ancestors.reverse()

    if stop_at is None:
        return ancestors
    if stop_at == node_id:
        return []
    for index, ancestor in enumerate(ancestors):
        if ancestor.pk == stop_at:
            return ancestors[index:]
    # The node is not a descendant of the allowed subtree root.
    return None


def get_fs_node_by_id(
        user: AbstractBaseUser,
        node_id: uuid.UUID,
) -> tuple[FsNode, list[FsNode]]:
    """
    Retrieve an active FsNode owned by the user by its UUID, with its ancestors.

    :param user: Node owner (owner-scope is mandatory, lookups are IDOR-safe).
    :param node_id: The UUID of the node.
    :return: A tuple of the node and its ancestors (root first).
    :raises FsNode.DoesNotExist: If the node is missing, foreign or tombstoned.
    """
    node: FsNode = FsNode.active.get(id=node_id, owner=user)
    return node, get_fs_node_ancestors(user, node.pk)
