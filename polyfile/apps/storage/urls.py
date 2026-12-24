from django.urls import path

from polyfile.apps.storage.api import (
    FavoritesListApiView,
    FavoriteToggleApiView,
    FsNodeCopyApiView,
    FsNodeDeletionJobStatusApiView,
    FsNodeListApiView,
    FsNodeMkdirApiView,
    FsNodePreviewApiView,
    FsNodeSearchApiView,
    FsNodeTouchApiView,
    StorageUsageApiView,
    TrashEmptyApiView,
    TrashEntryApiView,
    TrashEntryRestoreApiView,
    TrashListApiView,
)
from polyfile.apps.storage.node_access_api import (
    NodeAccessGrantActionApiView,
    NodeAccessGrantByNodeApiView,
    NodeAccessGrantsIncomingApiView,
    NodeAccessGrantsListApiView,
    NodeAccessGrantsOutgoingApiView,
)

urlpatterns = [
    # Nodes
    path('v1/fs-node/', FsNodeListApiView.as_view(), name='fs_node'),
    path('v1/fs-node/<uuid:node_id>/', FsNodeListApiView.as_view(), name='fs_node_by_id'),
    path('v1/fs-node/<uuid:node_id>/preview/<str:variant>/', FsNodePreviewApiView.as_view(), name='fs_node_preview'),
    path('v1/fs-node/search/', FsNodeSearchApiView.as_view(), name='fs_node_search'),
    path('v1/fs-node/mkdir', FsNodeMkdirApiView.as_view(), name='fs_node_mkdir'),
    path('v1/fs-node/touch', FsNodeTouchApiView.as_view(), name='fs_node_touch'),
    path('v1/fs-node/<uuid:node_id>/copy', FsNodeCopyApiView.as_view(), name='fs_node_copy'),
    path(
        'v1/fs-node/deletion-jobs/<uuid:job_id>/', FsNodeDeletionJobStatusApiView.as_view(),
        name='fs_node_deletion_job'),
    # Storage usage (flat file listing with space aggregates)
    path('v1/storage-usage/', StorageUsageApiView.as_view(), name='storage_usage'),
    path(
        'v1/fs-node/<uuid:node_id>/access-grants/', NodeAccessGrantByNodeApiView.as_view(),
        name='node_access_grants_by_node'),
    path(
        'v1/fs-node/<uuid:node_id>/access-grants/<uuid:grant_id>/',
        NodeAccessGrantByNodeApiView.as_view(),
        name='node_access_grant_detail'),
    # Favorites
    path('v1/favorites/', FavoritesListApiView.as_view(), name='favorites_list'),
    path('v1/favorites/toggle/', FavoriteToggleApiView.as_view(), name='favorites_toggle'),
    # Shared access (personal grants)
    path('v1/access-grants/', NodeAccessGrantsListApiView.as_view(), name='node_access_grants'),
    path(
        'v1/access-grants/<uuid:grant_id>/<str:action>/', NodeAccessGrantActionApiView.as_view(),
        name='node_access_grant_action'),
    path('v1/access-grants/incoming/', NodeAccessGrantsIncomingApiView.as_view(), name='node_access_grants_incoming'),
    path('v1/access-grants/outgoing/', NodeAccessGrantsOutgoingApiView.as_view(), name='node_access_grants_outgoing'),
    # Trash
    path('v1/trash/', TrashListApiView.as_view(), name='trash_list'),
    path('v1/trash/empty', TrashEmptyApiView.as_view(), name='trash_empty'),
    path('v1/trash/<uuid:entry_id>/', TrashEntryApiView.as_view(), name='trash_entry'),
    path('v1/trash/<uuid:entry_id>/restore', TrashEntryRestoreApiView.as_view(), name='trash_entry_restore'),
]
