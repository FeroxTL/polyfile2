from django.conf import settings
from django.conf.urls.static import static
from django.contrib import admin
from django.contrib.staticfiles.urls import staticfiles_urlpatterns
from django.urls import URLPattern, URLResolver, include, path, reverse_lazy
from django.views.generic import RedirectView

from polyfile.apps.storage.views import (
    archive_job_file_view,
    archive_job_status_view,
    archive_job_wait_view,
    download_file_view,
    editor_view,
    upload_file_view,
)
from polyfile.core import api
from polyfile.core.views import (
    dashboard_view,
    fs_node_browse_view,
    serve_docs,
    sharing_folder_redirect_view,
)

# APIs
api_patterns = [
    path("dashboard-context/", api.DashboardContextView.as_view()),
    path("api/v1/user/logout/", api.LogoutView.as_view()),
    path("api/", include("polyfile.apps.quota.urls")),
    path("api/", include("polyfile.apps.storage.urls")),
    # LocalDiskBackend urls todo: move to storage app? make dynamic?
    path("download/jobs/<uuid:job_id>/", archive_job_wait_view, name="archive_job_wait"),
    path("download/jobs/<uuid:job_id>/status/", archive_job_status_view, name="archive_job_status"),
    path("download/jobs/<uuid:job_id>/file/", archive_job_file_view, name="archive_job_file"),
    path("download/<uuid:pk>/", download_file_view, name="download_file"),
    path("upload/<token>/", upload_file_view, name="upload_file"),
]

# Public pages
public_page_patterns = [
    # Index or dashboard
    path(
        "",
        RedirectView.as_view(url=reverse_lazy("fs_node_browse", kwargs={"path": "/"})),
        name="index",
    ),
    path("files<path:path>", fs_node_browse_view, name="fs_node_browse"),
    path("editor/<uuid:node_id>/", editor_view, name="editor_page"),
    path(
        "shares",
        RedirectView.as_view(pattern_name="sharing_dashboard_links"),
        name="shares_dashboard",
    ),
    path("sharing/links", dashboard_view, name="sharing_dashboard_links"),
    path("sharing/folders", dashboard_view, name="sharing_dashboard_folders"),
    path(
        "sharing/folders/<uuid:node_id>",
        sharing_folder_redirect_view,
        name="sharing_dashboard_folder",
    ),
    path("trash", dashboard_view, name="trash_dashboard"),
    path("storage", dashboard_view, name="storage_dashboard"),
    path("search", dashboard_view, name="search_dashboard"),
    path("settings", dashboard_view, name="settings_index"),
    path("settings/appearance", dashboard_view, name="settings_appearance_dashboard"),
    path("settings/security", dashboard_view, name="settings_security_dashboard"),
    path("settings/viewer", dashboard_view, name="settings_viewer_dashboard"),
]

urlpatterns: list[URLPattern | URLResolver] = [
    # Registered before the admin resolver so /admin/status/ wins over /admin/.
    path("admin/status/", include("polyfile.apps.monitoring.urls")),
    path("admin/", admin.site.urls),
    path("", include("polyfile.apps.accounts.urls")),
    path("", include("polyfile.apps.share.urls")),
    path("", include(api_patterns)),
    path("", include(public_page_patterns)),
] + static('/docs/', document_root=settings.DOCS_DIR, view=serve_docs)

if settings.DEBUG_TOOLBAR_ENABLED:
    from debug_toolbar.toolbar import debug_toolbar_urls
    urlpatterns.extend(debug_toolbar_urls())

if settings.DEBUG:
    # What ``runserver`` wires up automatically in DEBUG, added to the URLconf
    # so any WSGI server resolves /static/ from app directories and
    # STATICFILES_DIRS without requiring collectstatic. Redundant under
    # runserver, which already serves static through StaticFilesHandler.
    urlpatterns.extend(staticfiles_urlpatterns())
