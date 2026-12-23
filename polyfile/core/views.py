import json
from dataclasses import asdict
from pathlib import PurePosixPath
from urllib.parse import quote, urljoin

from django.contrib.auth.decorators import login_required
from django.http import (
    FileResponse,
    Http404,
    HttpRequest,
    HttpResponse,
    HttpResponseRedirect,
)
from django.shortcuts import render
from django.urls import reverse
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.static import serve

from polyfile.apps.accounts.models import User
from polyfile.apps.accounts.utils import get_sidebar_urls
from polyfile.apps.storage.managers import (
    get_fs_node_ancestors,
    get_fs_node_by_path_name,
)
from polyfile.apps.storage.models import FsNode


def _resolve_initial_fs_node_id(user: User, path: str) -> str | None:
    """Resolve the UUID of the node the initial SPA route points to."""
    try:
        node = get_fs_node_by_path_name(user=user, path=PurePosixPath(path or "/"))
    except FsNode.DoesNotExist:
        return None
    return str(node.pk) if node is not None else None


@login_required
@ensure_csrf_cookie
def fs_node_browse_view(request: HttpRequest, path: str = '') -> HttpResponse:
    """Static page for SPA."""
    dashboard_urls = json.dumps(list(map(asdict, get_sidebar_urls(request.user))))

    return render(request, "file_list.html", context={
        "dashboard_urls": dashboard_urls,
        # Lets the SPA load the initial directory by UUID instead of by path.
        "initial_fs_node": {
            "path": path or "/",
            "node_id": _resolve_initial_fs_node_id(request.user, path),
        },
    })


@login_required
@ensure_csrf_cookie
def dashboard_view(request: HttpRequest) -> HttpResponse:
    """Static page for SPA."""
    dashboard_urls = json.dumps(list(map(asdict, get_sidebar_urls(request.user))))

    return render(request, "file_list.html", context={
        "dashboard_urls": dashboard_urls,
    })


@login_required
def sharing_folder_redirect_view(request: HttpRequest, node_id: str) -> HttpResponse:
    """Redirect legacy ``/sharing/folders/<uuid>`` links into the /files tree.

    The shared folder now lives as the recipient's alias in their own tree;
    the redirect goes to its display path. Without an alias (no grant, not
    accepted or a foreign UUID) the folders list is shown instead.
    """
    alias = FsNode.objects.filter(
        owner=request.user,
        link_target_id=node_id,
        type=FsNode.TypeChoices.SYMLINK,
        deleted_at__isnull=True,
        trashed_at__isnull=True,
        trash_retained_at__isnull=True,
    ).first()
    if alias is None:
        return HttpResponseRedirect(reverse("sharing_dashboard_folders"))

    names = [
        *(ancestor.name for ancestor in get_fs_node_ancestors(request.user, alias.pk)),
        alias.name,
    ]
    return HttpResponseRedirect(quote(f"/files/{'/'.join(names)}", safe="/"))


def serve_docs(request: HttpRequest, path: str, document_root: str) -> HttpResponse | FileResponse:
    """Serves static page for documentation (only for development)."""
    try:
        return serve(request, path, document_root)
    except Http404:
        return serve(request, urljoin(path, 'index.html'), document_root)
