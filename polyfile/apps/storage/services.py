import io
from typing import BinaryIO

from django.http import (
    FileResponse,
    Http404,
    HttpRequest,
    HttpResponse,
    HttpResponseNotModified,
)
from django.http.response import HttpResponseBase
from django.utils.http import http_date
from django.utils.translation import gettext as _
from django.views.static import was_modified_since

from polyfile.apps.accounts.models import User
from polyfile.apps.storage.models import FsNode
from polyfile.apps.storage.node_access import is_read_access
from polyfile.core.exceptions import NotFound, PermissionDenied


def has_download_access(user: User, fs_node: FsNode) -> bool:
    """
    Check if user may download the node.

    ``owner`` remains the canonical owner. Authenticated users may also access
    active personal ``NodeAccessGrant`` records. Public links still use
    ``skip_permission_check`` in ``serve_file`` and do not pass an arbitrary
    authenticated actor here.
    """
    if not isinstance(user, User):
        return False

    return is_read_access(user, fs_node)


class _RangeReader:
    """File-like wrapper reading at most ``length`` bytes, then reporting EOF.

    It deliberately exposes no ``seek``/``tell`` so ``FileResponse`` skips its
    whole-file ``Content-Length`` computation; the caller sets the range
    headers itself.
    """

    def __init__(self, fileobj: BinaryIO, length: int) -> None:
        self._fileobj = fileobj
        self._remaining = length

    def read(self, size: int = -1) -> bytes:
        if self._remaining <= 0:
            return b""
        if size is None or size < 0:
            size = self._remaining
        data = self._fileobj.read(min(size, self._remaining))
        self._remaining -= len(data)
        return data

    def close(self) -> None:
        self._fileobj.close()


def _parse_byte_range(header: str, size: int) -> tuple[int, int] | str | None:
    """Parse one ``Range: bytes=...`` header against a known file size.

    Returns ``(start, end)`` with an inclusive ``end`` for a satisfiable
    range, ``None`` when the header must be ignored (absent, unsupported
    syntax or multiple ranges — the whole file is served then), or the string
    ``"unsatisfiable"`` for a 416 answer when the range starts past the end
    of the file.
    """
    if not header.startswith("bytes="):
        return None
    spec = header[len("bytes="):]
    if not spec or "," in spec:
        return None
    if spec.startswith("-"):
        # Suffix range: the last N bytes, clamped to the file size.
        digits = spec[1:]
        if not digits.isdigit() or digits == "0":
            return None
        start = max(0, size - int(digits))
        if start > size - 1:
            return "unsatisfiable"
        return start, size - 1
    start_text, _, end_text = spec.partition("-")
    if not start_text.isdigit():
        return None
    start = int(start_text)
    if start > size - 1:
        return "unsatisfiable"
    if not end_text:
        return start, size - 1
    if not end_text.isdigit():
        return None
    end = min(int(end_text), size - 1)
    if end < start:
        return None
    return start, end


def serve_file(request: HttpRequest, fs_node: FsNode, skip_permission_check: bool = False) -> HttpResponseBase:
    """Serve static files below a given point in the directory structure.

    Single ``Range`` requests are answered with 206 so media players can
    seek. This streaming path is meant for dev/minimal configurations;
    production deployments should serve bytes from a reverse proxy (nginx
    ``X-Accel-Redirect``) or presigned storage URLs instead.
    """
    # TODO: this only handles FileStorageBackend

    if fs_node.is_directory:
        raise Http404(_('Directory indexes are not allowed here.'))

    if not skip_permission_check and not has_download_access(request.user, fs_node):
        # We assume the user is provided in the request (e.g., via auth)
        # If it's a public share, we handle the user context in the view
        raise PermissionDenied(_('You do not have access to this file'))

    # Respect the If-Modified-Since header.
    fs_node_timestamp = fs_node.modified_at.timestamp()
    if not was_modified_since(request.META.get('HTTP_IF_MODIFIED_SINCE'), fs_node_timestamp):
        return HttpResponseNotModified()

    try:
        fileobj = fs_node.file.open("rb")
    except FileNotFoundError as exc:
        # The DB row is live but the physical object vanished (e.g. removed by
        # an external cleanup); report it as missing instead of leaking a 500.
        raise NotFound(detail=_("File content is no longer available.")) from exc

    fileobj.seek(0, io.SEEK_END)
    size = fileobj.tell()
    file_kwargs = {
        "filename": fs_node.name,
        "content_type": fs_node.mime_type or "application/octet-stream",
        "as_attachment": request.GET.get("disposition") == "attachment",
    }
    response_headers = {
        "Last-Modified": http_date(fs_node_timestamp),
        "Accept-Ranges": "bytes",
    }

    # If-Range validation is skipped: a stale client simply gets the range it
    # asked for.
    parsed_range = _parse_byte_range(request.headers.get("Range", ""), size)
    if parsed_range == "unsatisfiable":
        fileobj.close()
        response = HttpResponse(status=416)
        response["Content-Range"] = f"bytes */{size}"
        return response
    if parsed_range is None:
        fileobj.seek(0)
        return FileResponse(fileobj, headers=response_headers, **file_kwargs)

    start, end = parsed_range
    length = end - start + 1
    fileobj.seek(start)
    response = FileResponse(
        _RangeReader(fileobj, length),
        headers=response_headers,
        **file_kwargs,
    )
    response.status_code = 206
    response["Content-Length"] = str(length)
    response["Content-Range"] = f"bytes {start}-{end}/{size}"
    return response
