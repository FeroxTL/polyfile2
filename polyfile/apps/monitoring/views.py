"""Read-only server status page shown to staff inside the Django admin."""

from datetime import timedelta
from typing import Final

from axes.models import AccessFailureLog
from django.conf import settings
from django.contrib import admin
from django.contrib.admin.views.decorators import staff_member_required
from django.core.checks import ERROR, WARNING, run_checks
from django.db.models import Q, Sum
from django.http import HttpRequest, HttpResponse
from django.shortcuts import render
from django.urls import reverse
from django.utils import timezone

from polyfile.apps.accounts.models import ApiKey
from polyfile.apps.share.models import SharedNode
from polyfile.apps.storage.models import (
    FsNode,
    FsNodeArchiveJob,
    FsNodeDeletionJob,
    NodeAccessGrant,
    PendingObjectDeletion,
    TempUpload,
)

# Status levels next to each metric. Thresholds are plain module constants so
# operators can tune them without touching environment configuration.
OK: Final[str] = "ok"
WARN: Final[str] = "warn"
BAD: Final[str] = "bad"

LEVEL_BADGES: Final[dict[str, str]] = {OK: "✅", WARN: "⚠️", BAD: "❌"}

FAILED_JOBS_WARN_COUNT = 1
FAILED_JOBS_BAD_COUNT = 5
BACKLOG_GOOD_MAX = 10
BACKLOG_BAD_MAX = 25
PENDING_STUCK_AFTER = timedelta(hours=1)
STUCK_OBJECT_ATTEMPTS = 5  # soft warning; parking happens at the worker's --outbox-max-attempts cap
UPLOADS_STUCK_AFTER = timedelta(minutes=30)
TRASH_EXPIRING_SOON = timedelta(hours=24)
TRASH_EXPIRED_BAD_COUNT = 5
ARCHIVE_EXPIRING_SOON = timedelta(days=7)
API_KEYS_EXPIRING_SOON_DAYS = 14
STALE_GRANTS_BAD_COUNT = 5
AXES_LOOKBACK = timedelta(hours=24)

# Binary units used by _human_size, matching the quota widget's formatting.
_SIZE_UNITS: Final[tuple[str, ...]] = ("B", "KB", "MB", "GB", "TB")
AXES_LOCKOUT_MULTIPLE = 10
HINT_WIDTH = 160


def _failed_jobs_level(count: int) -> str:
    if count >= FAILED_JOBS_BAD_COUNT:
        return BAD
    return WARN if count >= FAILED_JOBS_WARN_COUNT else OK


def _backlog_level(backlog: int, stuck_pending: bool) -> str:
    if stuck_pending or backlog > BACKLOG_BAD_MAX:
        return BAD
    return WARN if backlog > BACKLOG_GOOD_MAX else OK


def _trash_level(expired_count: int, expiring_soon_count: int) -> str:
    if expired_count >= TRASH_EXPIRED_BAD_COUNT:
        return BAD
    return WARN if expired_count or expiring_soon_count else OK


def _human_size(value: int) -> str:
    """Format a byte count with binary units (1 KB = 1024 B)."""
    if value < 1024:
        return f"{value} {_SIZE_UNITS[0]}"
    # Units are exact powers of 1024, so the unit index is floor(log2(value)) // 10;
    # bit_length() - 1 equals floor(log2(value)) for any positive integer.
    unit_index = min((value.bit_length() - 1) // 10, len(_SIZE_UNITS) - 1)
    amount: float = value / 1024 ** unit_index
    # Values here are always positive, so int() truncation is safe; equality
    # holds exactly when there is no fractional part (5 GB, not 5.0 GB).
    text = f"{amount:.0f}" if amount == int(amount) else f"{amount:.1f}"
    return f"{text} {_SIZE_UNITS[unit_index]}"


def _pending_wipe_level(pending_bytes: int, stuck_pending: bool) -> str:
    """Rows tombstoned for permanent deletion still block the user's quota."""
    if pending_bytes and stuck_pending:
        return BAD
    return WARN if pending_bytes else OK


def _hint(text: str, width: int = HINT_WIDTH) -> str:
    text = " ".join((text or "").split())
    return text[:width] + ("…" if len(text) > width else "")


def _row(label: str, value: object, level: str, hint: str = "", link: str = "") -> dict:
    return {
        "label": label,
        "value": value,
        "level": level,
        "emoji": LEVEL_BADGES[level],
        "hint": hint,
        "link": link,
    }


def _backend_type(config: object) -> str:
    path = config.get("BACKEND", "") if isinstance(config, dict) else ""
    return path.rsplit(".", 1)[-1] or "—"


@staff_member_required
def server_status_view(request: HttpRequest) -> HttpResponse:
    now = timezone.now()

    # Background deletion jobs.
    failed_jobs_qs = FsNodeDeletionJob.objects.filter(status=FsNodeDeletionJob.Status.FAILED)
    failed_job_count = failed_jobs_qs.count()
    latest_failed = failed_jobs_qs.order_by("-created_at").first()
    failed_hint = ""
    if latest_failed:
        error = _hint(latest_failed.last_error, HINT_WIDTH - len(latest_failed.root_node_name))
        failed_hint = f"{latest_failed.root_node_name}: {error}" if error else latest_failed.root_node_name
    backlog_qs = FsNodeDeletionJob.objects.filter(
        status__in=(FsNodeDeletionJob.Status.PENDING, FsNodeDeletionJob.Status.RUNNING),
    )
    backlog = backlog_qs.count()
    stuck_pending = backlog_qs.filter(created_at__lte=now - PENDING_STUCK_AFTER).count()
    deletion_changelist = reverse("admin:storage_fsnodedeletionjob_changelist")

    # Tombstoned rows still in the database: quota stays charged until these are
    # physically deleted, which happens once run_deletion_worker drains its queue.
    pending_wipe_qset = FsNode.objects.filter(deleted_at__isnull=False)
    pending_wipe_bytes = pending_wipe_qset.aggregate(size=Sum("size"))["size"] or 0
    top_users_by_pending = [
        f"{row['owner__username'] or '?'} {_human_size(row['total'])}"
        for row in pending_wipe_qset.values("owner__username")
        .annotate(total=Sum("size"))
        .order_by("-total")[:3]
    ]

    # Physical objects whose deletion keeps failing.
    pending_objects = PendingObjectDeletion.objects.all()
    object_total = pending_objects.count()
    capped_objects = pending_objects.filter(attempts__gte=STUCK_OBJECT_ATTEMPTS).count()

    active_uploads = TempUpload.objects.filter(
        status__in=(TempUpload.Status.UPLOADING, TempUpload.Status.PROCESSING),
    )
    stuck_uploads = active_uploads.filter(created_at__lte=now - UPLOADS_STUCK_AFTER).count()

    trashed_qs = FsNode.objects.filter(trashed_at__isnull=False)
    expired_trash = trashed_qs.filter(trash_purge_after__lt=now).count()
    expiring_soon_trash = trashed_qs.filter(
        trash_purge_after__gte=now, trash_purge_after__lte=now + TRASH_EXPIRING_SOON,
    ).count()

    failed_archives = FsNodeArchiveJob.objects.filter(status=FsNodeArchiveJob.Status.FAILED).count()
    expiring_archives = FsNodeArchiveJob.objects.filter(
        status__in=FsNodeArchiveJob.ACTIVE_STATUSES,
        expires_at__isnull=False,
        expires_at__gte=now,
        expires_at__lte=now + ARCHIVE_EXPIRING_SOON,
    ).count()

    stale_grants = NodeAccessGrant.objects.filter(
        state=NodeAccessGrant.State.PENDING,
        created_at__lte=now - timedelta(days=settings.POLYFILE_SHARING_OFFER_TTL_DAYS),
    ).count()
    active_shares = SharedNode.objects.filter(revoked_at__isnull=True).filter(
        Q(expires_at__isnull=True) | Q(expires_at__gte=now),
    )
    expiring_shares = active_shares.filter(
        expires_at__isnull=False, expires_at__lte=now + ARCHIVE_EXPIRING_SOON,
    ).count()

    active_api_keys = ApiKey.objects.filter(revoked_at__isnull=True).filter(
        Q(expires_at__isnull=True) | Q(expires_at__gte=now),
    )
    expiring_api_keys = active_api_keys.filter(
        expires_at__isnull=False, expires_at__lt=now + timedelta(days=API_KEYS_EXPIRING_SOON_DAYS),
    ).count()

    blocks = [
        {
            "title": "Background deletion",
            "rows": [
                _row(
                    "Failed jobs", failed_job_count, _failed_jobs_level(failed_job_count),
                    hint=failed_hint, link=f"{deletion_changelist}?status=failed",
                ),
                _row(
                    "Pending / running backlog", backlog, _backlog_level(backlog, stuck_pending > 0),
                    hint=(
                        "Some jobs have been pending for over an hour — is run_deletion_worker running?"
                        if stuck_pending else ""
                    ),
                    link=deletion_changelist,
                ),
                _row(
                    "Pending physical deletion", _human_size(pending_wipe_bytes),
                    _pending_wipe_level(pending_wipe_bytes, stuck_pending > 0),
                    hint=(
                        ", ".join(top_users_by_pending) if pending_wipe_bytes else ""
                    ),
                ),
            ],
        },
        {
            "title": "Stuck object deletions",
            "rows": [
                _row(
                    "Pending objects", object_total,
                    BAD if capped_objects else (WARN if object_total else OK),
                    hint=f"{capped_objects} row(s) failed {STUCK_OBJECT_ATTEMPTS}+ times" if capped_objects else "",
                    link=reverse("admin:storage_pendingobjectdeletion_changelist"),
                ),
            ],
        },
        {
            "title": "Uploads",
            "rows": [
                _row(
                    "Active upload sessions", active_uploads.count(),
                    BAD if stuck_uploads else OK,
                    hint=f"{stuck_uploads} session(s) running too long" if stuck_uploads else "",
                ),
            ],
        },
        {
            "title": "Trash",
            "rows": [
                _row(
                    "Trashed entries", trashed_qs.count(), _trash_level(expired_trash, expiring_soon_trash),
                    hint=(
                        f"{expired_trash} past retention, {expiring_soon_trash} expiring within 24 h — "
                        "run purge_expired_trash if the cron is missing"
                        if expired_trash or expiring_soon_trash else ""
                    ),
                ),
            ],
        },
        {
            "title": "Archives",
            "rows": [
                _row(
                    "Failed jobs", failed_archives, _failed_jobs_level(failed_archives),
                    link=f"{reverse('admin:storage_fsnodearchivejob_changelist')}?status=failed",
                ),
                _row(
                    "Expiring within 7 days", expiring_archives, WARN if expiring_archives else OK,
                ),
            ],
        },
        {
            "title": "Sharing",
            "rows": [
                _row(
                    "Stale pending grants", stale_grants,
                    BAD if stale_grants >= STALE_GRANTS_BAD_COUNT else (WARN if stale_grants else OK),
                    hint=(
                        f"offers older than {settings.POLYFILE_SHARING_OFFER_TTL_DAYS} days "
                        "may have been ignored by recipients"
                    ),
                    link=reverse("admin:storage_nodeaccessgrant_changelist") + "?state=pending",
                ),
                _row(
                    "Public links expiring within 7 days", expiring_shares, WARN if expiring_shares else OK,
                ),
            ],
        },
        {
            "title": "API keys",
            "rows": [
                _row("Active keys", active_api_keys.count(), OK),
                _row(
                    "Expiring within 14 days", expiring_api_keys, WARN if expiring_api_keys else OK,
                    link=reverse("admin:accounts_apikey_changelist"),
                ),
            ],
        },
    ]

    if getattr(settings, "AXES_ENABLED", True):
        fails_qs = AccessFailureLog.objects.filter(attempt_time__gte=now - AXES_LOOKBACK)
        failed_logins = fails_qs.count()
        locked_pairs = sorted(
            set(fails_qs.filter(locked_out=True).values_list("username", "ip_address"))
        )[:3]
        lockout_budget = settings.AXES_FAILURE_LIMIT * AXES_LOCKOUT_MULTIPLE
        hint = ""
        if locked_pairs:
            hint = ", ".join(f"{u or 'anonymous'}@{ip or '?'}" for u, ip in locked_pairs) + " locked out"
        elif failed_logins:
            hint = f"{failed_logins} failed login(s) in the last 24 h"
        blocks.append({
            "title": "Brute-force protection",
            "rows": [
                _row(
                    "Failed logins (24 h)", failed_logins,
                    BAD if locked_pairs or failed_logins >= lockout_budget else (WARN if failed_logins else OK),
                    hint=hint,
                ),
            ],
        })

    check_results = run_checks(app_configs=None)
    error_items = [c for c in check_results if c.level == ERROR]
    warning_items = [c for c in check_results if c.level == WARNING]
    check_items = [
        {"badge": LEVEL_BADGES[BAD], "id": item.id or "-", "msg": _hint(item.msg, 300)}
        for item in error_items + warning_items
    ]

    backends = [
        {"key": key, "type": _backend_type(settings.STORAGE_BACKENDS[key])}
        for key in sorted(settings.STORAGE_BACKENDS)
    ]

    return render(request, "monitoring/status.html", {
        # Standard admin chrome: header, app sidebar, user menu.
        **admin.site.each_context(request),
        "blocks": blocks,
        "check_items": check_items,
        "backends": backends,
    })
