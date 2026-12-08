"""Cursor (keyset) pagination for FsNode children listings.

The listing order is always "directories first", then the requested sort key,
then deterministic tiebreakers. A cursor stores the last returned row's sort
values, so the next page continues strictly after it and stays stable while the
directory is being modified.
"""

from __future__ import annotations

import base64
import binascii
import datetime
import hashlib
import hmac
import json
import uuid
from dataclasses import dataclass
from typing import Any

from django.conf import settings
from django.db import models
from django.db.models import Case, F, IntegerField, Q, Value, When
from django.db.models.functions import Lower

from polyfile.apps.storage.models import FsNode
from polyfile.core import exceptions

DEFAULT_LIMIT = 200
MAX_LIMIT = 1000

DEFAULT_SORT = "name"
DEFAULT_ORDER = "asc"
SORT_CHOICES = ("name", "size", "created_at", "modified_at")
ORDER_CHOICES = ("asc", "desc")

CURSOR_VERSION = 1
# A cursor carries two copies of the name (raw and lower-cased), so the upper
# bound is driven by FsNode.name: 255 characters in UTF-8 plus JSON/base64
# overhead.
CURSOR_MAX_LENGTH = 4096

_SIGNATURE_LENGTH = 16
_MAX_NAME_LENGTH = 1024

# sort key -> (ORM lookup name, expected cursor value type)
_SORT_FIELDS: dict[str, tuple[str, type[int | str | datetime.datetime]]] = {
    "name": ("sort_name", str),
    "size": ("size", int),
    "created_at": ("created_at", datetime.datetime),
    "modified_at": ("modified_at", datetime.datetime),
}


@dataclass(frozen=True)
class PageCursor:
    """Position of the last row of the previous page."""

    rank: int
    key: int | str | datetime.datetime
    lower_name: str
    name: str
    node_id: uuid.UUID


def _invalid_cursor(message: str = "Invalid cursor.") -> exceptions.FieldValidationError:
    return exceptions.FieldValidationError(detail={"cursor": [message]})


def validate_limit(limit: int) -> int:
    """Bound the page size to a sane range."""
    if isinstance(limit, bool) or not isinstance(limit, int):
        raise exceptions.FieldValidationError(
            detail={"limit": ["Must be an integer."]},
        )
    if not 1 <= limit <= MAX_LIMIT:
        raise exceptions.FieldValidationError(
            detail={"limit": [f"Must be between 1 and {MAX_LIMIT}."]},
        )
    return limit


def validate_sort_order(sort: str, order: str) -> None:
    """Validate the requested sort mode against the whitelist."""
    if sort not in SORT_CHOICES:
        raise exceptions.FieldValidationError(
            detail={"sort": [f"Must be one of: {', '.join(SORT_CHOICES)}."]},
        )
    if order not in ORDER_CHOICES:
        raise exceptions.FieldValidationError(
            detail={"order": [f"Must be one of: {', '.join(ORDER_CHOICES)}."]},
        )


def _sort_expression(sort: str) -> models.Expression:
    if sort == "name":
        return Lower("name")
    return F(sort)


def _rank_expression() -> models.Expression:
    return Case(
        When(
            type__in=(FsNode.TypeChoices.DIRECTORY, FsNode.TypeChoices.SYMLINK),
            then=Value(0),
        ),
        default=Value(1),
        output_field=IntegerField(),
    )


def order_children(
    queryset: models.QuerySet,
    *,
    sort: str = DEFAULT_SORT,
    order: str = DEFAULT_ORDER,
) -> models.QuerySet:
    """Apply the canonical listing order: directories first, then `sort`."""
    validate_sort_order(sort, order)

    key_field, _ = _SORT_FIELDS[sort]
    direction = "-" if order == "desc" else ""
    ordering = ["rank", f"{direction}{key_field}"]
    # Tiebreakers are always ascending: equal sizes/dates fall back to the
    # name, which keeps every page deterministic.
    ordering.extend(
        field for field in ("sort_name", "name", "id") if field != key_field
    )

    return queryset.annotate(
        rank=_rank_expression(),
        sort_name=Lower("name"),
    ).order_by(*ordering)


def _signature(context_key: str, sort: str, order: str) -> str:
    message = f"v{CURSOR_VERSION}|{context_key}|{sort}|{order}".encode()
    digest = hmac.new(
        settings.SECRET_KEY.encode(),
        message,
        hashlib.sha256,
    ).hexdigest()
    return digest[:_SIGNATURE_LENGTH]


def _encode_json(payload: dict[str, Any]) -> str:
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode_json(raw: str) -> dict[str, Any]:
    if not raw or len(raw) > CURSOR_MAX_LENGTH:
        raise _invalid_cursor()

    padding = "=" * (-len(raw) % 4)
    try:
        decoded = base64.urlsafe_b64decode(raw + padding)
    except (binascii.Error, ValueError):
        raise _invalid_cursor()

    try:
        payload = json.loads(decoded)
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise _invalid_cursor()

    if not isinstance(payload, dict):
        raise _invalid_cursor()
    return payload


def encode_cursor(
    row: FsNode,
    *,
    sort: str,
    order: str,
    context_key: str,
) -> str:
    """Build an opaque cursor pointing at `row` in the given listing."""
    key_field, _ = _SORT_FIELDS[sort]
    key = getattr(row, key_field)

    return _encode_json({
        "v": CURSOR_VERSION,
        "s": sort,
        "d": order,
        "r": row.rank,
        "k": key.isoformat() if isinstance(key, datetime.datetime) else key,
        "l": row.sort_name,
        "n": row.name,
        "i": str(row.pk),
        "c": _signature(context_key, sort, order),
    })


def _parse_key(value: Any, expected_type: type) -> int | str | datetime.datetime:
    if expected_type is int:
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            raise _invalid_cursor()
        return value

    if expected_type is datetime.datetime:
        if not isinstance(value, str):
            raise _invalid_cursor()
        try:
            parsed = datetime.datetime.fromisoformat(value)
        except ValueError:
            raise _invalid_cursor()
        if parsed.tzinfo is None:
            raise _invalid_cursor()
        return parsed

    if not isinstance(value, str) or len(value) > _MAX_NAME_LENGTH:
        raise _invalid_cursor()
    return value


def _parse_name(value: Any) -> str:
    if not isinstance(value, str) or len(value) > _MAX_NAME_LENGTH:
        raise _invalid_cursor()
    return value


def decode_cursor(
    raw: str,
    *,
    sort: str,
    order: str,
    context_key: str,
) -> PageCursor:
    """Validate and decode a cursor issued for this listing."""
    payload = _decode_json(raw)

    if payload.get("v") != CURSOR_VERSION:
        raise _invalid_cursor()

    if payload.get("s") != sort or payload.get("d") != order:
        raise _invalid_cursor(
            "Cursor does not match the requested sort order.",
        )

    signature = payload.get("c")
    if not isinstance(signature, str) or not hmac.compare_digest(
        signature,
        _signature(context_key, sort, order),
    ):
        raise _invalid_cursor()

    rank = payload.get("r")
    if isinstance(rank, bool) or rank not in (0, 1):
        raise _invalid_cursor()

    expected_type = _SORT_FIELDS[sort][1]
    key = _parse_key(payload.get("k"), expected_type)

    try:
        node_id = uuid.UUID(payload.get("i"))
    except (TypeError, ValueError):
        raise _invalid_cursor()

    return PageCursor(
        rank=rank,
        key=key,
        lower_name=_parse_name(payload.get("l")),
        name=_parse_name(payload.get("n")),
        node_id=node_id,
    )


def _keyset_filter(cursor: PageCursor, *, sort: str, order: str) -> Q:
    key_field, _ = _SORT_FIELDS[sort]
    comparison = "lt" if order == "desc" else "gt"

    return (
        Q(rank__gt=cursor.rank)
        | Q(**{"rank": cursor.rank, f"{key_field}__{comparison}": cursor.key})
        | Q(**{
            "rank": cursor.rank,
            key_field: cursor.key,
            "sort_name__gt": cursor.lower_name,
        })
        | Q(**{
            "rank": cursor.rank,
            key_field: cursor.key,
            "sort_name": cursor.lower_name,
            "name__gt": cursor.name,
        })
        | Q(**{
            "rank": cursor.rank,
            key_field: cursor.key,
            "sort_name": cursor.lower_name,
            "name": cursor.name,
            "id__gt": cursor.node_id,
        })
    )


def paginate_children(
    queryset: models.QuerySet,
    *,
    limit: int = DEFAULT_LIMIT,
    cursor: str | None = None,
    sort: str = DEFAULT_SORT,
    order: str = DEFAULT_ORDER,
    context_key: str,
) -> tuple[list[FsNode], str | None]:
    """Return one page of children and the cursor of the next page."""
    validate_limit(limit)
    validate_sort_order(sort, order)

    queryset = order_children(queryset, sort=sort, order=order)

    if cursor:
        parsed = decode_cursor(
            cursor,
            sort=sort,
            order=order,
            context_key=context_key,
        )
        queryset = queryset.filter(_keyset_filter(parsed, sort=sort, order=order))

    rows = list(queryset[: limit + 1])
    has_more = len(rows) > limit
    rows = rows[:limit]

    next_cursor = None
    if has_more:
        next_cursor = encode_cursor(
            rows[-1],
            sort=sort,
            order=order,
            context_key=context_key,
        )

    return rows, next_cursor
