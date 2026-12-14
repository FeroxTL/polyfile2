"""Copying nodes within or across owner trees.

Unlike :func:`polyfile.apps.storage.utils.transfer_subtree` (an owner change
that never touches bytes), a copy duplicates the physical objects: the copy
belongs to the destination owner and lives on their storage, so every file
gets a fresh object key and fresh bytes.
"""

import uuid
from collections import defaultdict, deque

from django.db import transaction
from django_cte import CTE, with_cte

from polyfile.apps.accounts.models import User
from polyfile.apps.quota import services as quota_services
from polyfile.apps.storage import resolver
from polyfile.apps.storage.handler import fs_storages, resolve_storage_key
from polyfile.apps.storage.managers import get_fs_node_ancestors
from polyfile.apps.storage.models import FsNode, PendingObjectDeletion
from polyfile.apps.storage.naming import next_free_name
from polyfile.apps.storage.upload_service import _build_object_key
from polyfile.core import exceptions


def _active_subtree(source: FsNode) -> list[FsNode]:
    """Active nodes of the source subtree, breadth-first (parents first)."""
    cte = CTE.recursive(
        lambda cte: FsNode.objects.filter(pk=source.pk)
        .values("pk")
        .union(
            cte.join(FsNode, parent_id=cte.col.pk).values("pk"),
            all=True,
        )
    )
    rows = with_cte(cte, select=cte.join(FsNode, pk=cte.col.pk).values("pk"))
    subtree_ids = [row["pk"] for row in rows]

    nodes = {
        node.pk: node
        for node in FsNode.objects.filter(pk__in=subtree_ids).filter(
            deleted_at__isnull=True,
            trashed_at__isnull=True,
            trash_retained_at__isnull=True,
        )
    }
    # Breadth-first over the active subgraph; shared folder links (and their
    # non-existent children) are navigation-only and never copied.
    children_by_parent: defaultdict[uuid.UUID, list[uuid.UUID]] = defaultdict(list)
    for node in nodes.values():
        if node.parent_id is not None:
            children_by_parent[node.parent_id].append(node.pk)

    ordered = []
    queue = deque([source.pk]) if source.pk in nodes else deque()
    seen = set()
    while queue:
        current = queue.popleft()
        if current in seen:
            continue
        seen.add(current)
        node = nodes.pop(current)
        if node.is_symlink:
            continue
        ordered.append(node)
        queue.extend(children_by_parent.get(current, ()))
    return ordered


def _copy_file_object(source: FsNode, copy: FsNode) -> str | None:
    """Duplicate the source object under a fresh key; returns the new key."""
    if not source.object_key:
        return None
    source_backend = fs_storages[source.storage_key]
    dest_backend = fs_storages[copy.storage_key]
    new_key = _build_object_key(copy)
    with source_backend.open(source.object_key, "rb") as content:
        dest_backend.save(new_key, content)
    return new_key


def copy_fs_node(
        user: User,
        node_id: uuid.UUID,
        parent_id: uuid.UUID | None = None,
) -> FsNode:
    """Copy an active node (with its subtree) to the destination directory.

    The source may be a foreign node shared with the user (viewer is enough:
    copying is a read-level operation). The destination resolves through the
    alias boundary; the copy belongs to the destination owner (their storage
    and quota). Shares, grants, favorites and upload sessions are not copied.

    :raises FsNodeNotFoundError: Unknown node, no access or a broken link.
    :raises FsNodeIsNotADirectoryError: The destination is a file.
    :raises BadRequest: The source is a shared folder link.
    :raises FsNodeMoveError: The destination lies inside the copied subtree.
    :return: The copy of the source root (the top node).
    """
    source, _access = resolver.resolve_node(user, node_id)
    if source.is_symlink:
        raise exceptions.BadRequest(
            detail="Shared folder links can not be copied",
        )

    dest_owner, dest_dir, dest_access = resolver.resolve_write_dir(user, parent_id)
    resolver.ensure_can_write(dest_access)
    if dest_dir is not None:
        ancestors = {
            ancestor.pk
            for ancestor in get_fs_node_ancestors(user=dest_owner, node_id=dest_dir.pk)
        }
        if source.pk in ancestors:
            raise exceptions.FsNodeMoveError(
                detail=f'Cannot copy "{source.name}" into its own subtree',
            )

    tree = _active_subtree(source)
    if not tree:
        raise exceptions.FsNodeNotFoundError(
            detail=f'Can not access node "{node_id}" - no such file or directory',
        )

    total_bytes = sum(node.size or 0 for node in tree)
    total_nodes = len(tree)
    dest_parent_id = dest_dir.pk if dest_dir is not None else None

    # Reserve the whole copy on the destination first: a full quota fails
    # before any row or physical object is created.
    quota_services.consume_nodes(dest_owner, total_nodes)
    quota_services.consume_bytes(dest_owner, total_bytes)

    copied_objects: list[tuple[str, str]] = []
    try:
        with transaction.atomic():
            root_name = next_free_name(dest_owner, dest_parent_id, source.name)
            dest_storage_key = resolve_storage_key(dest_owner)
            copies: dict[uuid.UUID, FsNode] = {}
            for node in tree:
                copy = FsNode.objects.create(
                    type=node.type,
                    name=root_name if node.pk == source.pk else node.name,
                    owner=dest_owner,
                    storage_key=dest_storage_key,
                    parent_id=(
                        dest_parent_id if node.pk == source.pk
                        else copies[node.parent_id].pk
                    ),
                    size=node.size,
                    md5=node.md5,
                    mime_type=node.mime_type,
                )
                copies[node.pk] = copy
                if node.is_file:
                    new_key = _copy_file_object(node, copy)
                    if new_key:
                        copied_objects.append((copy.storage_key, new_key))
                        copy.object_key = new_key
                        copy.save(update_fields=("object_key",))
    except Exception:
        # Broad on purpose: whatever failed, the quota reservation is returned
        # and the already copied objects are queued for deletion (the rows are
        # rolled back by the atomic block).
        quota_services.release_usage(
            dest_owner, bytes_delta=total_bytes, nodes_delta=total_nodes,
        )
        for storage_key, key in copied_objects:
            PendingObjectDeletion.objects.get_or_create(
                storage_key=storage_key,
                object_key=key,
            )
        raise

    return copies[source.pk]
