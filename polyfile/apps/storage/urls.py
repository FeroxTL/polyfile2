from django.urls import path

from polyfile.apps.storage.api import (
    FavoritesListApiView,
    FavoriteToggleApiView,
    FsNodeDeletionJobStatusApiView,
    FsNodeListApiView,
    FsNodeMkdirApiView,
    FsNodePreviewApiView,
    FsNodeSearchApiView,
    FsNodeTouchApiView,
    TrashEmptyApiView,
    TrashEntryApiView,
    TrashEntryRestoreApiView,
    TrashListApiView,
)

urlpatterns = [
    # Nodes
    path('v1/fs-node/', FsNodeListApiView.as_view(), name='fs_node'),
    path('v1/fs-node/<uuid:node_id>/', FsNodeListApiView.as_view(), name='fs_node_by_id'),
    path('v1/fs-node/<uuid:node_id>/preview/<str:variant>/', FsNodePreviewApiView.as_view(), name='fs_node_preview'),
    path('v1/fs-node/search/', FsNodeSearchApiView.as_view(), name='fs_node_search'),
    path('v1/fs-node/mkdir', FsNodeMkdirApiView.as_view(), name='fs_node_mkdir'),
    path('v1/fs-node/touch', FsNodeTouchApiView.as_view(), name='fs_node_touch'),
    path('v1/fs-node/deletion-jobs/<uuid:job_id>/', FsNodeDeletionJobStatusApiView.as_view(), name='fs_node_deletion_job'),
    # Favorites
    path('v1/favorites/', FavoritesListApiView.as_view(), name='favorites_list'),
    path('v1/favorites/toggle/', FavoriteToggleApiView.as_view(), name='favorites_toggle'),
    # Trash
    path('v1/trash/', TrashListApiView.as_view(), name='trash_list'),
    path('v1/trash/empty', TrashEmptyApiView.as_view(), name='trash_empty'),
    path('v1/trash/<uuid:entry_id>/', TrashEntryApiView.as_view(), name='trash_entry'),
    path('v1/trash/<uuid:entry_id>/restore', TrashEntryRestoreApiView.as_view(), name='trash_entry_restore'),
]
