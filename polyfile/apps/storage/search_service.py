"""FsNode search service and cursor pagination."""

from __future__ import annotations

import base64
import binascii
import datetime
import hashlib
import hmac
import json
import typing
import uuid

from django.conf import settings
from django.db import models
from django.db.models import Q
from django.db.models.functions import Lower
from django.utils.timezone import now

from polyfile.apps.accounts.models import User
from polyfile.apps.storage import constants
from polyfile.apps.storage.models import FsNode
from polyfile.core import exceptions

DEFAULT_SEARCH_LIMIT = 50
MAX_SEARCH_LIMIT = 200
SEARCH_CURSOR_VERSION = 2
_SEARCH_SIGNATURE_LENGTH = 16
_SEARCH_CURSOR_MAX_LENGTH = 4096

SORT_CHOICES = ("name", "size", "created_at", "modified_at")
ORDER_CHOICES = ("asc", "desc")
DEFAULT_SORT = "name"
DEFAULT_ORDER = "asc"


def _signature() -> str:
    message = f"v{SEARCH_CURSOR_VERSION}|fs_node_search".encode()
    digest = hmac.new(
        settings.SECRET_KEY.encode(),
        message,
        hashlib.sha256,
    ).hexdigest()
    return digest[:_SEARCH_SIGNATURE_LENGTH]


def _encode_cursor_payload(payload: dict[str, typing.Any]) -> str:
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode_cursor_payload(raw: str) -> dict[str, typing.Any]:
    if not raw or len(raw) > _SEARCH_CURSOR_MAX_LENGTH:
        raise exceptions.FieldValidationError(detail={"cursor": ["Invalid cursor."]})

    padding = "=" * (-len(raw) % 4)
    try:
        decoded = base64.urlsafe_b64decode(raw + padding)
    except (binascii.Error, ValueError):
        raise exceptions.FieldValidationError(detail={"cursor": ["Invalid cursor."]})

    try:
        payload = json.loads(decoded)
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise exceptions.FieldValidationError(detail={"cursor": ["Invalid cursor."]})

    if not isinstance(payload, dict):
        raise exceptions.FieldValidationError(detail={"cursor": ["Invalid cursor."]})
    return payload


def _sort_key_field(sort: str) -> str:
    """Return the annotated ORM field name used for the requested sort."""
    if sort == "name":
        return "sort_name"
    return sort


def _annotate_sort_key(queryset: models.QuerySet, sort: str) -> models.QuerySet:
    """Annotate the queryset with the sort key expression if needed."""
    if sort == "name":
        return queryset.annotate(sort_name=Lower("name"))
    return queryset


def _serialize_key(value: typing.Any) -> typing.Any:
    """Serialize a cursor key value for JSON storage."""
    if isinstance(value, datetime.datetime):
        return value.isoformat()
    return value


def _parse_key(value: typing.Any, sort: str) -> str | int | datetime.datetime:
    """Parse and validate a cursor key value according to the sort mode."""
    if sort in ("created_at", "modified_at"):
        if not isinstance(value, str):
            raise exceptions.FieldValidationError(detail={"cursor": ["Invalid cursor."]})
        try:
            parsed = datetime.datetime.fromisoformat(value)
        except ValueError:
            raise exceptions.FieldValidationError(detail={"cursor": ["Invalid cursor."]})
        if parsed.tzinfo is None:
            raise exceptions.FieldValidationError(detail={"cursor": ["Invalid cursor."]})
        return parsed

    if sort == "size":
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            raise exceptions.FieldValidationError(detail={"cursor": ["Invalid cursor."]})
        return value

    if not isinstance(value, str):
        raise exceptions.FieldValidationError(detail={"cursor": ["Invalid cursor."]})
    return value


def encode_search_cursor(row: FsNode, sort: str) -> str:
    """Build an opaque cursor for the next page of search results."""
    key_field = _sort_key_field(sort)
    key = getattr(row, key_field)
    return _encode_cursor_payload({
        "v": SEARCH_CURSOR_VERSION,
        "s": sort,
        "k": _serialize_key(key),
        "n": row.name,
        "i": str(row.pk),
        "c": _signature(),
    })


def decode_search_cursor(raw: str, *, sort: str) -> tuple[str | int | datetime.datetime, str, uuid.UUID]:
    """Decode and validate a search cursor for the requested sort mode."""
    payload = _decode_cursor_payload(raw)

    if payload.get("v") != SEARCH_CURSOR_VERSION:
        raise exceptions.FieldValidationError(detail={"cursor": ["Invalid cursor."]})

    if payload.get("s") != sort:
        raise exceptions.FieldValidationError(
            detail={"cursor": ["Cursor does not match the requested sort."]},
        )

    signature = payload.get("c")
    if not isinstance(signature, str) or not hmac.compare_digest(
        signature,
        _signature(),
    ):
        raise exceptions.FieldValidationError(detail={"cursor": ["Invalid cursor."]})

    key = _parse_key(payload.get("k"), sort)
    name = payload.get("n")
    if not isinstance(name, str):
        raise exceptions.FieldValidationError(detail={"cursor": ["Invalid cursor."]})

    try:
        node_id = uuid.UUID(payload.get("i"))
    except (TypeError, ValueError):
        raise exceptions.FieldValidationError(detail={"cursor": ["Invalid cursor."]})

    return key, name, node_id


def _modified_range(
    preset: str | None,
    custom_after: datetime.datetime | None,
    custom_before: datetime.datetime | None,
) -> tuple[datetime.datetime | None, datetime.datetime | None]:
    """Resolve the modified-at filter range from a preset or custom bounds."""
    if preset is None:
        return custom_after, custom_before

    if preset == constants.ModifiedPreset.CUSTOM:
        return custom_after, custom_before

    current = now()
    if preset == constants.ModifiedPreset.TODAY:
        start = current.replace(hour=0, minute=0, second=0, microsecond=0)
        return start, current
    if preset == constants.ModifiedPreset.LAST_7_DAYS:
        return current - datetime.timedelta(days=7), current
    if preset == constants.ModifiedPreset.LAST_30_DAYS:
        return current - datetime.timedelta(days=30), current
    if preset == constants.ModifiedPreset.THIS_YEAR:
        start = current.replace(month=1, day=1, hour=0, minute=0, second=0, microsecond=0)
        return start, current
    if preset == constants.ModifiedPreset.LAST_YEAR:
        start = current.replace(year=current.year - 1, month=1, day=1, hour=0, minute=0, second=0, microsecond=0)
        end = current.replace(
            year=current.year - 1, month=12, day=31, hour=23, minute=59, second=59, microsecond=999999
        )
        return start, end

    raise ValueError(f"Unknown modified preset: {preset}")


def _apply_filters(
    queryset: models.QuerySet,
    *,
    query: str,
    node_type: str | None,
    mime_group: str | None,
    modified_after: datetime.datetime | None,
    modified_before: datetime.datetime | None,
) -> models.QuerySet:
    """Apply name, type, mime group and date filters to the queryset."""
    queryset = queryset.filter(name__icontains=query)

    if node_type is not None:
        queryset = queryset.filter(type=node_type)

    if mime_group is not None:
        queryset = queryset.filter(constants.mime_group_filter(mime_group))

    if modified_after is not None:
        queryset = queryset.filter(modified_at__gte=modified_after)
    if modified_before is not None:
        queryset = queryset.filter(modified_at__lte=modified_before)

    return queryset


def _order_search_results(queryset: models.QuerySet, *, sort: str, order: str) -> models.QuerySet:
    """Apply the requested sort order with deterministic tiebreakers."""
    if sort not in SORT_CHOICES:
        raise exceptions.FieldValidationError(
            detail={"sort": [f"Must be one of: {', '.join(SORT_CHOICES)}."]},
        )
    if order not in ORDER_CHOICES:
        raise exceptions.FieldValidationError(
            detail={"order": [f"Must be one of: {', '.join(ORDER_CHOICES)}."]},
        )

    key_field = _sort_key_field(sort)
    direction = "-" if order == "desc" else ""
    ordering = [f"{direction}{key_field}", "name", "id"]
    return queryset.order_by(*ordering)


def _keyset_filter(
    cursor_key: str | int | datetime.datetime,
    cursor_name: str,
    cursor_id: uuid.UUID,
    *,
    sort: str,
    order: str,
) -> Q:
    """Return the keyset filter that continues the listing after the cursor."""
    key_field = _sort_key_field(sort)
    comparison = "lt" if order == "desc" else "gt"

    return (
        Q(**{f"{key_field}__{comparison}": cursor_key})
        | Q(**{key_field: cursor_key, "name__gt": cursor_name})
        | Q(**{key_field: cursor_key, "name": cursor_name, "id__gt": cursor_id})
    )


def search_fs_nodes(
    user: User,
    query: str,
    *,
    node_type: str | None = None,
    mime_group: str | None = None,
    modified_preset: str | None = None,
    modified_after: datetime.datetime | None = None,
    modified_before: datetime.datetime | None = None,
    sort: str = DEFAULT_SORT,
    order: str = DEFAULT_ORDER,
    limit: int = DEFAULT_SEARCH_LIMIT,
    cursor: str | None = None,
) -> tuple[list[FsNode], str | None]:
    """
    Search active FsNodes owned by ``user`` by name substring.

    Results are ordered by the requested ``sort``/``order`` with ``name`` and
    ``id`` tiebreakers for deterministic pagination. The returned cursor can be
    passed back to fetch the next page.
    """
    if not 1 <= limit <= MAX_SEARCH_LIMIT:
        raise exceptions.FieldValidationError(
            detail={"limit": [f"Must be between 1 and {MAX_SEARCH_LIMIT}."]},
        )

    modified_after, modified_before = _modified_range(
        modified_preset,
        modified_after,
        modified_before,
    )

    queryset = FsNode.active.filter(
        owner=user,
    ).select_related(
        "parent",
    )
    queryset = _annotate_sort_key(queryset, sort)

    queryset = _apply_filters(
        queryset,
        query=query,
        node_type=node_type,
        mime_group=mime_group,
        modified_after=modified_after,
        modified_before=modified_before,
    )

    queryset = _order_search_results(queryset, sort=sort, order=order)

    if cursor:
        cursor_key, cursor_name, cursor_id = decode_search_cursor(
            cursor,
            sort=sort,
        )
        queryset = queryset.filter(
            _keyset_filter(
                cursor_key,
                cursor_name,
                cursor_id,
                sort=sort,
                order=order,
            ),
        )

    rows = list(queryset[: limit + 1])
    has_more = len(rows) > limit
    rows = rows[:limit]

    next_cursor = None
    if has_more:
        next_cursor = encode_search_cursor(rows[-1], sort=sort)

    return rows, next_cursor
