"""Favourites for files and directories.

Favourites are user-specific: the same ``FsNode`` can be favourited by many
users. The service keeps the API views free of queryset and ownership logic.
"""

import uuid

from django.db.models import QuerySet

from polyfile.apps.accounts.models import User
from polyfile.apps.storage.models import FsNode, UserFsNodeFavorite
from polyfile.core import exceptions


def list_favorites(user: User) -> QuerySet[UserFsNodeFavorite]:
    """Return the user's favourites among active, owned nodes."""
    return (
        UserFsNodeFavorite.objects.filter(
            user=user,
            fs_node__in=FsNode.active.filter(owner=user),
        )
        .select_related("fs_node")
    )


def toggle_favorite(
    user: User,
    node_id: uuid.UUID,
) -> tuple[bool, UserFsNodeFavorite | None]:
    """Add or remove a favourite; return ``(favorited, favorite)``.

    Only active nodes owned by ``user`` can be favourited. Trashed and deleted
    nodes stay out of the list until they are restored.
    """
    try:
        node = FsNode.active.get(id=node_id, owner=user)
    except FsNode.DoesNotExist:
        raise exceptions.NotFound("Node not found")

    favorite = UserFsNodeFavorite.objects.filter(user=user, fs_node=node).first()
    if favorite is not None:
        favorite.delete()
        return False, None

    favorite = UserFsNodeFavorite.objects.create(user=user, fs_node=node)
    return True, favorite
