"""HTTP helpers shared by HTML pages and API endpoints."""

import typing

from django.http import HttpRequest, HttpResponse, JsonResponse
from django.shortcuts import render
from django.utils.cache import patch_vary_headers

from polyfile.core.exceptions import HttpException

_JSON_FORMAT = "json"
_HTML_FORMAT = "html"

_ERROR_TITLES = {
    403: "Access denied",
    404: "Not found",
    410: "No longer available",
    429: "Too many requests",
}


def wants_html(request: HttpRequest) -> bool:
    """Return whether the client explicitly prefers an HTML document.

    Browsers send ``Accept: text/html`` when the user navigates to a URL, while
    API clients and the archive polling script send ``Accept: application/json``.
    Unknown clients (``*/*``) keep receiving JSON so existing API behavior is
    unchanged.
    """
    if (fmt := request.GET.get("format", "").lower()) in (_JSON_FORMAT, _HTML_FORMAT):
        return fmt == _HTML_FORMAT

    if request.headers.get("X-Requested-With") == "XMLHttpRequest":
        return False

    accept = request.headers.get("Accept", "")
    return "text/html" in accept and "application/json" not in accept


def vary_on_accept(response: HttpResponse) -> HttpResponse:
    """Mark a response as content-negotiated on the ``Accept`` header.

    Uses ``patch_vary_headers`` so headers added by middleware or decorators
    (for example ``Vary: Cookie`` from ``login_required``) are preserved.
    """
    patch_vary_headers(response, ("Accept",))
    return response


def error_payload(
    *,
    error_id: str,
    description: str,
    detail: typing.Any,
    detail_key: str = "detail",
    extra: dict[str, typing.Any] | None = None,
) -> dict[str, typing.Any]:
    """Build the standard API JSON error body.

    ``detail_key`` exists for legacy endpoints that still emit ``message``.
    """
    return {
        "error_id": error_id,
        "description": description,
        detail_key: detail,
        **(extra or {}),
    }


def json_error_response(
    exception: HttpException,
    *,
    detail: typing.Any = None,
    detail_key: str = "detail",
) -> JsonResponse:
    """Render an ``HttpException`` as a JSON response with its status."""
    return JsonResponse(
        error_payload(
            error_id=exception.error_code,
            description=exception.description,
            detail=exception.detail if detail is None else detail,
            detail_key=detail_key,
            extra=exception.extra,
        ),
        status=exception.status_code,
    )


def render_error_page(
    request: HttpRequest,
    *,
    status: int,
    message: str,
    title: str | None = None,
    action_label: str | None = None,
    action_url: str | None = None,
) -> HttpResponse:
    """Render a standalone HTML error page for browser navigation.

    ``action_label``/``action_url`` override the bottom link (defaults live in
    ``error.html`` via ``|default:``: "Return to your files" → "/"). For
    throttled responses pass e.g. "Try again" plus the original URL, so retrying
    is one click away.
    """
    return vary_on_accept(render(
        request,
        "error.html",
        status=status,
        context={
            "title": title or _ERROR_TITLES.get(status, "Request failed"),
            "message": message,
            "action_label": action_label,
            "action_url": action_url,
        },
    ))
