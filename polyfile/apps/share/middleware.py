"""Fixed-window rate limiting for the anonymous public-share surface."""

import time
from collections.abc import Callable

from axes.helpers import get_client_ip_address
from django.conf import settings
from django.core.cache import cache
from django.http import HttpRequest, HttpResponseBase, JsonResponse

from polyfile.core.exceptions import TooManyRequests
from polyfile.core.http import render_error_page, vary_on_accept, wants_html

WINDOW_SECONDS = 60

# Anonymous public-share URLs counted against the budget, by URL name
# (``ResolverMatch.url_name``, see ``polyfile/apps/share/urls.py``). A new
# anonymous route is covered only when it appears here — no path prefix magic.
_THROTTLED_SHARE_NAMES = frozenset({
    "share-browse",           # /s/<token>/...
    "share-download",         # signed direct file download
    "share-archive-file",     # signed archive delivery
    "share-api-detail-path",  # anonymous JSON listing
})

# Cheap, cacheable surfaces bypass the budget: previews are reachable only
# through valid signed URLs and keyed by content fingerprint; archive status
# polling belongs to the download flow (rebuilds are deduplicated job-side).
_BYPASS_SHARE_NAMES = frozenset({
    "share-preview",          # list thumbnails
    "share-archive-status",   # modal / wait-page polling
})


def _throttled_response(request: HttpRequest, retry_after: int) -> HttpResponseBase:
    """Return a 429 in the caller's preferred format.

    Browsers navigating to a share page must not see raw JSON; API clients do.
    Unknown clients keep receiving JSON, matching ``wants_html`` semantics.
    """
    message = f"Rate limit reached for public share requests. Try again in {retry_after} seconds."
    if wants_html(request):
        return render_error_page(
            request,
            status=TooManyRequests.status_code,
            message=message,
            action_label="Try again",
            # Retry is one click: re-request the very URL that just got 429'd.
            action_url=request.get_full_path(),
        )
    exception = TooManyRequests(message)
    response = vary_on_accept(JsonResponse(
        {
            "error_id": exception.error_code,
            "description": exception.description,
            "detail": exception.detail,
        },
        status=exception.status_code,
    ))
    response["Retry-After"] = str(retry_after)
    return response


class ShareRateLimitMiddleware:
    """Throttle anonymous public-share requests to a fixed window per IP.

    Covers the surfaces reachable without a session that can be enumerated or
    amplified into expensive work: ``/s/`` (public share pages, downloads,
    archive delivery) and ``/api/shares/detail/`` (anonymous JSON listing).
    django-axes only guards login/API-key endpoints; this is the
    public-share counterpart.

    Classification runs in ``process_view``, after Django has resolved the URL,
    and keys off the URL *name* from ``ResolverMatch`` instead of path prefixes:
    new anonymous routes are covered by adding one name to
    ``_THROTTLED_SHARE_NAMES`` (keep in sync with ``urls.py``), while everything
    else — even URLs sharing a prefix, e.g. authenticated ``/api/shares/list`` —
    stays out of scope. Cheap cacheable surfaces bypass it via
    ``_BYPASS_SHARE_NAMES``.

    Counters live in Django's cache under ``share-throttle:<ip>:<minute>``.
    The default locmem backend counts per process; for multi-worker deployments
    point ``CACHES`` at a shared store (e.g. Redis) so limits are global.
    Client IP follows the same django-ipware trust rules as django-axes
    (``AXES_BEHIND_PROXY``, ``AXES_IPWARE_PROXY_TRUSTED_IPS``).
    """

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponseBase]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponseBase:
        return self.get_response(request)

    @staticmethod
    def process_view(request: HttpRequest, *args, **kwargs) -> HttpResponseBase | None:
        """Throttle named anonymous-share requests before any view work runs."""
        limit = settings.POLYFILE_SHARE_RATE_LIMIT_PER_MINUTE

        if request.method not in ("GET", "HEAD") or limit <= 0:
            return None

        # Set by Django before process_view runs; no need to guard it defensively.
        match = request.resolver_match
        if (
            match is None
            or match.url_name not in _THROTTLED_SHARE_NAMES
            or match.url_name in _BYPASS_SHARE_NAMES
        ):
            return None

        ip = get_client_ip_address(request) or "unknown"
        bucket = int(time.time()) // WINDOW_SECONDS
        key = f"share-throttle:{ip}:{bucket}"
        # First request of a minute seeds the counter with its TTL; later ones
        # increment atomically. Redis INCR self-creates keys but never sets a
        # TTL, so the seed is needed on every backend.
        if not cache.add(key, 1, timeout=WINDOW_SECONDS):
            try:
                count = cache.incr(key)
            except (KeyError, ValueError):
                # Counter corrupted or evicted mid-window; fail closed.
                return _throttled_response(request, WINDOW_SECONDS)
        else:
            count = 1

        if count > limit:
            retry_after = max(1, int((bucket + 1) * WINDOW_SECONDS - time.time()))
            return _throttled_response(request, retry_after)
        return None
