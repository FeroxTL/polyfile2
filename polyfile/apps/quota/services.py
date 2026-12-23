"""Quota services: policy resolution, usage accounting and enforcement.

Policy resolution order (exactly one policy wins, never a sum/max):

1. :class:`UserQuotaOverride` of the user;
2. :class:`QuotaGroup` of the user;
3. the :class:`QuotaPolicy` with ``is_default=True``;
4. no policy — unlimited.

Usage is kept in the denormalized :class:`QuotaUsage` counters. Growth is
applied with an atomic conditional ``UPDATE`` so concurrent requests cannot
overshoot a limit:

.. code-block:: sql

    UPDATE quota_usage SET used_bytes = used_bytes + :delta
    WHERE user_id = :uid AND used_bytes + :delta <= :limit

``0`` updated rows means the limit is exceeded. Decrements never fail and are
floored at zero. The ``recalculate_quota_usage`` command reconciles drift.
"""

import logging
import uuid
from datetime import timedelta

from django.conf import settings
from django.db import models
from django.utils.timezone import now

from polyfile.apps.accounts.models import User
from polyfile.apps.quota.models import (
    QuotaMembership,
    QuotaPolicy,
    QuotaUsage,
    UserQuotaOverride,
)
from polyfile.apps.storage.models import FsNode, TempUpload
from polyfile.core import exceptions

logger = logging.getLogger(__name__)
# Dedicated audit channel for quota rejections (who, how much, which limit).
# Route it separately from the general log to keep denials greppable/alertable.
audit_logger = logging.getLogger("polyfile.apps.quota.audit")

_POLICY_CACHE_ATTR = "_polyfile_effective_quota"
_MISSING = object()

_DIMENSION_MESSAGES = {
    "bytes": "Storage quota exceeded: {used} of {limit} bytes used, requested {requested} more.",
    "nodes": "Item quota exceeded: {used} of {limit} items used, requested {requested} more.",
    "active_shares": "Public link quota exceeded: {used} of {limit} active links used.",
}


def quota_enabled() -> bool:
    """Return whether quota enforcement is active."""
    return bool(getattr(settings, "POLYFILE_QUOTA_ENABLED", False))


def upload_session_ttl() -> timedelta:
    """TTL of an unfinished upload session."""
    ttl = getattr(settings, "POLYFILE_QUOTA_UPLOAD_SESSION_TTL", timedelta(hours=1))
    return ttl if isinstance(ttl, timedelta) else timedelta(seconds=float(ttl))


def _user_pk(user: User | int) -> int:
    return user.pk if hasattr(user, "pk") else int(user)


def resolve_quota(user: User) -> tuple[QuotaPolicy | None, str | None]:
    """Resolve the effective ``(policy, source)`` for ``user``.

    The result is cached on the user instance for the duration of the request.
    """
    cached = user.__dict__.get(_POLICY_CACHE_ATTR, _MISSING)
    if cached is not _MISSING:
        return cached

    override = (
        UserQuotaOverride.objects
        .filter(user=user)
        .select_related("policy")
        .first()
    )
    if override is not None:
        result = (override.policy, f"override:{override.policy.name}")
    else:
        membership = (
            QuotaMembership.objects
            .filter(user=user)
            .select_related("group__policy")
            .first()
        )
        if membership is not None:
            result = (membership.group.policy, f"group:{membership.group.name}")
        else:
            policy = QuotaPolicy.objects.filter(is_default=True).first()
            result = (policy, f"default:{policy.name}") if policy is not None else (None, None)

    user.__dict__[_POLICY_CACHE_ATTR] = result
    return result


def invalidate_policy_cache(user: User) -> None:
    """Drop the per-request policy cache (after admin/group/override changes)."""
    user.__dict__.pop(_POLICY_CACHE_ATTR, None)


def get_effective_policy(user: User) -> QuotaPolicy | None:
    """Return the single policy that applies to ``user`` or ``None`` (unlimited)."""
    policy, _ = resolve_quota(user)
    return policy


# == Usage counters ==

def _ensure_usage(user: User | int) -> QuotaUsage:
    usage, _ = QuotaUsage.objects.get_or_create(user_id=_user_pk(user))
    return usage


def get_usage_values(user: User | int) -> tuple[int, int, int]:
    """Return ``(used_bytes, used_nodes, reserved_bytes)`` without creating a row."""
    usage = QuotaUsage.objects.filter(user_id=_user_pk(user)).first()
    if usage is None:
        return 0, 0, 0
    return usage.used_bytes, usage.used_nodes, usage.reserved_bytes


def _log_rejection(
        user: User | int,
        *,
        dimension: str,
        limit: int,
        used: int | None,
        requested: int,
) -> None:
    """Write one audit record per quota rejection (plan §17)."""
    audit_logger.info(
        "quota rejection: user=%s dimension=%s used=%s limit=%s requested=%s",
        _user_pk(user),
        dimension,
        used,
        limit,
        requested,
    )


def _quota_error(
        user: User | int,
        dimension: str,
        *,
        limit: int,
        used: int,
        requested: int = 1,
) -> exceptions.QuotaExceeded:
    remaining = max(0, limit - used)
    message = _DIMENSION_MESSAGES.get(dimension, _DIMENSION_MESSAGES["bytes"]).format(
        used=used,
        limit=limit,
        requested=requested,
    )
    _log_rejection(user, dimension=dimension, limit=limit, used=used, requested=requested)
    return exceptions.QuotaExceeded(
        detail=message,
        extra={
            "limit": limit,
            "used": used,
            "requested": requested,
            "remaining": remaining,
            "dimension": dimension,
        },
    )


def consume_nodes(user: User | int, count: int = 1) -> None:
    """Atomically reserve ``count`` node slots; raise ``QuotaExceeded`` when full.

    No-op when quotas are disabled or ``count`` is not positive.
    """
    if count <= 0 or not quota_enabled():
        return
    policy = get_effective_policy(user) if hasattr(user, "pk") else None
    limit = policy.max_nodes if policy is not None else None
    usage = _ensure_usage(user)
    if limit is None:
        QuotaUsage.objects.filter(pk=usage.pk).update(used_nodes=models.F("used_nodes") + count)
        return
    updated = QuotaUsage.objects.filter(
        pk=usage.pk,
        used_nodes__lte=limit - count,
    ).update(used_nodes=models.F("used_nodes") + count)
    if not updated:
        usage.refresh_from_db()
        raise _quota_error(user, "nodes", limit=limit, used=usage.used_nodes, requested=count)


def release_nodes(user: User | int, count: int = 1) -> None:
    """Atomically return ``count`` node slots (floored at zero).

    No-op when quotas are disabled: :func:`consume_nodes` does not touch the
    counters in that mode either, so the two stay symmetric.
    """
    if count <= 0 or not quota_enabled():
        return
    usage = QuotaUsage.objects.filter(user_id=_user_pk(user)).first()
    if usage is None:
        return
    updated = QuotaUsage.objects.filter(pk=usage.pk, used_nodes__gte=count).update(
        used_nodes=models.F("used_nodes") - count,
    )
    if not updated:
        # Partial coverage only: floor the counter instead of going negative.
        QuotaUsage.objects.filter(pk=usage.pk).update(used_nodes=0)


def consume_bytes(user: User | int, delta: int) -> None:
    """Atomically grow ``used_bytes`` by ``delta``; raise ``QuotaExceeded`` when full.

    No-op when quotas are disabled or ``delta`` is not positive. Shrinking is
    handled by :func:`release_bytes` and never fails.
    """
    if delta <= 0 or not quota_enabled():
        return
    policy = get_effective_policy(user) if hasattr(user, "pk") else None
    limit = policy.max_bytes if policy is not None else None
    usage = _ensure_usage(user)
    if limit is None:
        QuotaUsage.objects.filter(pk=usage.pk).update(used_bytes=models.F("used_bytes") + delta)
        return
    updated = QuotaUsage.objects.filter(
        pk=usage.pk,
        used_bytes__lte=limit - delta,
    ).update(used_bytes=models.F("used_bytes") + delta)
    if not updated:
        usage.refresh_from_db()
        raise _quota_error(user, "bytes", limit=limit, used=usage.used_bytes, requested=delta)


def release_bytes(user: User | int, delta: int) -> None:
    """Atomically shrink ``used_bytes`` by ``delta`` (floored at zero).

    No-op when quotas are disabled (symmetric with :func:`consume_bytes`).
    """
    if delta <= 0 or not quota_enabled():
        return
    usage = QuotaUsage.objects.filter(user_id=_user_pk(user)).first()
    if usage is None:
        return
    updated = QuotaUsage.objects.filter(pk=usage.pk, used_bytes__gte=delta).update(
        used_bytes=models.F("used_bytes") - delta,
    )
    if not updated:
        # Partial coverage only: floor the counter instead of going negative.
        QuotaUsage.objects.filter(pk=usage.pk).update(used_bytes=0)


def release_usage(user: User | int, *, bytes_delta: int = 0, nodes_delta: int = 0) -> None:
    """Release bytes and nodes for ``user`` in one go (deletion paths)."""
    if bytes_delta > 0:
        release_bytes(user, bytes_delta)
    if nodes_delta > 0:
        release_nodes(user, nodes_delta)


def reserve_bytes(user: User | int, amount: int) -> None:
    """Track a pending-upload reservation in ``reserved_bytes``."""
    if amount <= 0 or not quota_enabled():
        return
    usage = _ensure_usage(user)
    QuotaUsage.objects.filter(pk=usage.pk).update(
        reserved_bytes=models.F("reserved_bytes") + amount,
    )


def release_reserved_bytes(user: User | int, amount: int) -> None:
    """Return a pending-upload reservation (floored at zero).

    No-op when quotas are disabled (symmetric with :func:`reserve_bytes`).
    """
    if amount <= 0 or not quota_enabled():
        return
    usage = QuotaUsage.objects.filter(user_id=_user_pk(user)).first()
    if usage is None:
        return
    updated = QuotaUsage.objects.filter(pk=usage.pk, reserved_bytes__gte=amount).update(
        reserved_bytes=models.F("reserved_bytes") - amount,
    )
    if not updated:
        # Partial coverage only: floor the counter instead of going negative.
        QuotaUsage.objects.filter(pk=usage.pk).update(reserved_bytes=0)


# == Enforcement ==

def check_file_size(user: User | int, size: int | None) -> None:
    """Reject ``size`` bytes when it exceeds the per-file limit.

    ``None`` means "unknown" (chunked upload without ``Content-Length``); the
    authoritative check in :func:`polyfile.apps.storage.upload_service.save_upload`
    counts the actually received bytes.
    """
    if not size or size <= 0 or not quota_enabled() or not hasattr(user, "pk"):
        return
    policy = get_effective_policy(user)
    limit = policy.max_file_size if policy is not None else None
    if limit is not None and size > limit:
        _log_rejection(user, dimension="file_size", limit=limit, used=None, requested=size)
        raise exceptions.FileTooLarge(
            detail=f"File is too large: {size} bytes exceeds the {limit} bytes limit.",
            extra={"limit": limit, "requested": size, "dimension": "file_size"},
        )


def count_active_uploads(user: User | int, *, exclude_node_id: uuid.UUID | None = None) -> int:
    """Count live upload sessions of ``user`` (UPLOADING, within the TTL)."""

    cutoff = now() - upload_session_ttl()
    queryset = TempUpload.objects.filter(
        fs_node__owner_id=_user_pk(user),
        status__in=(TempUpload.Status.UPLOADING, TempUpload.Status.PROCESSING),
        created_at__gte=cutoff,
    )
    if exclude_node_id is not None:
        queryset = queryset.exclude(fs_node_id=exclude_node_id)
    return queryset.count()


def check_concurrent_uploads(user: User, *, exclude_node_id: uuid.UUID | None = None) -> None:
    """Raise ``TooManyConcurrentUploads`` when the session limit is reached."""
    if not quota_enabled():
        return
    policy = get_effective_policy(user)
    limit = policy.max_concurrent_uploads if policy is not None else None
    if limit is None:
        return
    used = count_active_uploads(user, exclude_node_id=exclude_node_id)
    if used >= limit:
        _log_rejection(user, dimension="concurrent_uploads", limit=limit, used=used, requested=1)
        raise exceptions.TooManyConcurrentUploads(
            detail=f"Too many concurrent uploads: {used} of {limit} sessions active.",
            extra={"limit": limit, "used": used, "dimension": "concurrent_uploads"},
        )


def count_active_shares(user: User | int, *, exclude_node_id: uuid.UUID | None = None) -> int:
    """Count active public links of ``user``."""
    from polyfile.apps.share.models import SharedNode

    queryset = SharedNode.active.filter(owner_id=_user_pk(user))
    if exclude_node_id is not None:
        queryset = queryset.exclude(root_fs_node_id=exclude_node_id)
    return queryset.count()


def check_active_shares(user: User, *, exclude_node_id: uuid.UUID | None = None) -> None:
    """Raise ``QuotaExceeded`` when a new public link would exceed the limit."""
    if not quota_enabled():
        return
    policy = get_effective_policy(user)
    limit = policy.max_active_shares if policy is not None else None
    if limit is None:
        return
    used = count_active_shares(user, exclude_node_id=exclude_node_id)
    if used >= limit:
        raise _quota_error(user, "active_shares", limit=limit, used=used)


# == Reconciliation and API payload ==

def calculate_usage(user_id: int) -> tuple[int, int]:
    """Compute the factual ``(used_bytes, used_nodes)`` from ``FsNode`` rows.

    Counts every non-tombstoned node of the user: active, trashed and retained
    scaffolding. Directories contribute bytes of zero.
    """

    aggregate = (
        FsNode.objects
        .filter(owner_id=user_id, deleted_at__isnull=True)
        # Shared folder links carry no data and must not consume the
        # recipient's node quota.
        .exclude(type=FsNode.TypeChoices.SYMLINK)
        .aggregate(bytes=models.Sum("size"), nodes=models.Count("pk"))
    )
    return aggregate["bytes"] or 0, aggregate["nodes"] or 0


def recalculate_usage(user: User | int) -> QuotaUsage:
    """Recompute and store the usage counters of one user."""
    used_bytes, used_nodes = calculate_usage(_user_pk(user))
    usage, _ = QuotaUsage.objects.get_or_create(user_id=_user_pk(user))
    usage.used_bytes = used_bytes
    usage.used_nodes = used_nodes
    usage.save(update_fields=("used_bytes", "used_nodes", "updated_at"))
    return usage


_LIMIT_LABELS = {
    "bytes": "Storage",
    "nodes": "Items",
    "active_shares": "Public links",
    "concurrent_uploads": "Concurrent uploads",
    "max_file_size": "Max file size",
}


def _limit_entry(
        key: str,
        *,
        used: int | None,
        limit: int | None,
        unit: str,
        track_usage: bool = True,
) -> dict:
    entry: dict = {"key": key, "label": _LIMIT_LABELS[key], "limit": limit, "unit": unit}
    if track_usage:
        entry["used"] = used if used is not None else 0
    if limit is not None:
        entry["remaining"] = max(0, limit - (used or 0))
        if track_usage:
            if limit > 0:
                entry["percent"] = round(((used or 0) / limit) * 100, 2)
            else:
                entry["percent"] = 100.0 if (used or 0) > 0 else 0.0
    else:
        entry["remaining"] = None
        entry["percent"] = None
    return entry


def build_quota_payload(user: User) -> dict:
    """Build the ``GET /api/v1/quota/`` response for ``user``."""
    if not quota_enabled():
        return {"enabled": False, "source": None, "limits": []}

    policy, source = resolve_quota(user)
    used_bytes, used_nodes, _reserved = get_usage_values(user)

    # Tombstones still occupy space until the deletion worker physically
    # removes them; quota already charges for them, so report what awaits
    # that sweep (files only: zero-size rows and directories take no space).
    pending = (
        FsNode.objects
        .filter(owner_id=_user_pk(user), deleted_at__isnull=False, size__gt=0)
        .aggregate(bytes=models.Sum("size"), files=models.Count("pk"))
    )
    limits = policy.get_limits() if policy is not None else {
        "bytes": None,
        "nodes": None,
        "file_size": None,
        "active_shares": None,
        "concurrent_uploads": None,
    }

    return {
        "enabled": True,
        "source": source,
        "used_bytes": used_bytes,
        "limit_bytes": limits["bytes"],
        "used_nodes": used_nodes,
        "limit_nodes": limits["nodes"],
        "pending_bytes": pending["bytes"] or 0,
        "pending_files": pending["files"] or 0,
        "limits": [
            _limit_entry("bytes", used=used_bytes, limit=limits["bytes"], unit="bytes"),
            _limit_entry("nodes", used=used_nodes, limit=limits["nodes"], unit="count"),
            _limit_entry(
                "active_shares",
                used=count_active_shares(user),
                limit=limits["active_shares"],
                unit="count",
            ),
            _limit_entry(
                "concurrent_uploads",
                used=count_active_uploads(user),
                limit=limits["concurrent_uploads"],
                unit="count",
            ),
            _limit_entry(
                "max_file_size",
                used=None,
                limit=limits["file_size"],
                unit="bytes",
                track_usage=False,
            ),
        ],
    }
