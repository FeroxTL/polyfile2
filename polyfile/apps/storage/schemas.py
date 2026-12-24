import typing
from pathlib import PurePosixPath

import marshmallow.types
from django.core.exceptions import ObjectDoesNotExist
from django.http.request import HttpRequest
from django.urls import reverse
from marshmallow import Schema, fields, validate, validates_schema
from marshmallow.experimental.context import Context

from polyfile.apps.accounts.models import User
from polyfile.apps.share.models import SharedNode
from polyfile.apps.share.utils import get_public_share_url
from polyfile.apps.storage import (
    constants,
    pagination,
    preview_service,
    search_service,
    storage_usage_service,
)
from polyfile.apps.storage.models import FsNode
from polyfile.apps.storage.resolver import is_symlink_target_valid

# Request is required to build absolute public share URLs.
ShareUrlRequestContext = Context[object]


def ensure_absolute_path(value: str | bytes) -> PurePosixPath:
    """
    Adapts path to CTE queryset appropriate.

    "" -> "/"
    "/" -> "/"
    "/foo/" -> "/foo"
    "foo/" -> "/foo"
    "foo/bar" -> "/foo/bar"
    "/foo/bar" -> "/foo/bar"
    "/foo/bar/" -> "/foo/bar"
    "//foo/bar/" -> "/foo/bar"
    "/foo/bar.jpg" -> "/foo/bar.jpg"

    :raises UnicodeDecodeError: If path can not be decoded.
    """
    path = PurePosixPath(fields.utils.ensure_text_type(value))

    if not path.is_absolute():
        # Handles relative paths ("foo/bar")
        path = PurePosixPath("/") / path

    if path.is_relative_to("//"):
        # Handles "network shared" files ("//foo/bar")
        path = PurePosixPath("/") / path.relative_to("//")

    return path


class PathField(fields.Field[str]):
    """Uses `ensure_absolute_path` for path validation."""
    default_error_messages: marshmallow.types.ErrorMessages = {
        'invalid_utf8': 'Not a valid utf-8 string.',
    }

    def _deserialize(self, value: typing.Any, *args, **kwargs) -> PurePosixPath:
        try:
            return ensure_absolute_path(value)
        except UnicodeDecodeError as error:
            raise self.make_error('invalid_utf8') from error


# == FsNode list ==


class NodeAccessPayloadSchema(Schema):
    """Effective access context for an FsNode response."""

    id = fields.UUID(dump_only=True, allow_none=True)
    role = fields.Str(dump_only=True, required=True)
    is_shared = fields.Bool(dump_only=True)
    can_write = fields.Bool(dump_only=True)


class FsNodeListPaginationRequestParams(typing.TypedDict):
    """Pagination params shared by FsNode listings."""
    limit: int
    sort: str
    order: str
    cursor: str | None


class FsNodeListPaginationRequestSchema(Schema):
    """Pagination and sorting params for FsNode children listings."""
    limit = fields.Int(
        required=False,
        load_default=pagination.DEFAULT_LIMIT,
        validate=validate.Range(min=1, max=pagination.MAX_LIMIT),
    )
    sort = fields.Str(
        required=False,
        load_default=pagination.DEFAULT_SORT,
        validate=validate.OneOf(pagination.SORT_CHOICES),
    )
    order = fields.Str(
        required=False,
        load_default=pagination.DEFAULT_ORDER,
        validate=validate.OneOf(pagination.ORDER_CHOICES),
    )
    cursor = fields.Str(
        required=False,
        load_default=None,
        allow_none=True,
        validate=validate.Length(max=pagination.CURSOR_MAX_LENGTH),
    )


class FsNodeListRequestParams(FsNodeListPaginationRequestParams):
    """Return value of FsNodeListRequestSchema().dump()."""
    path: PurePosixPath


class FsNodeListRequestSchema(FsNodeListPaginationRequestSchema):
    """File list filter params."""
    path = PathField(required=False, load_default=PurePosixPath('/'))


class FsNodeItemSchema(Schema):
    """FsNode list response - child items."""
    id = fields.UUID(dump_only=True, allow_none=True)
    parent_id = fields.UUID(dump_only=True, allow_none=True)
    name = fields.Str(required=True, allow_none=False)
    type = fields.Str(dump_only=True)
    link_target_id = fields.Method("get_link_target_id", dump_only=True, allow_none=True)
    link_state = fields.Method("get_link_state", dump_only=True, allow_none=True)
    created_at = fields.DateTime(dump_only=True)
    modified_at = fields.DateTime(dump_only=True)
    size = fields.Int(dump_only=True)
    mime_type = fields.Str(dump_only=True)
    md5 = fields.Str(dump_only=True)
    file = fields.Method("get_file", dump_only=True)
    download_url = fields.Method('get_download_url', dump_only=True)
    preview_urls = fields.Method('get_preview_urls', dump_only=True)
    access = fields.Method("get_access", dump_only=True, allow_none=True)

    @staticmethod
    def get_link_target_id(obj: FsNode) -> str | None:
        if obj.is_symlink and obj.link_target_id:
            return str(obj.link_target_id)
        return None

    @staticmethod
    def get_link_state(obj: FsNode) -> str | None:
        if not obj.is_symlink:
            return None
        if not is_symlink_target_valid(obj.link_target):
            return "broken"
        return "ok"

    @staticmethod
    def get_access(obj: FsNode) -> dict | None:
        """Return server-computed capabilities, never trust the client."""
        access = getattr(obj, "_fs_node_access", None)
        if access is None or not obj.pk:
            return None
        return access.as_payload()

    @staticmethod
    def get_preview_urls(obj: FsNode) -> dict[str, str]:
        if not obj.pk or obj._state.adding:
            return {}
        return {
            variant: reverse("fs_node_preview", kwargs={
                "node_id": obj.pk,
                "variant": variant,
            })
            for variant in preview_service.preview_variants_for(obj)
        }

    @staticmethod
    def get_file(obj: FsNode) -> str:
        return obj.object_key or ""

    @staticmethod
    def get_download_url(obj: FsNode) -> str:
        if obj.is_file and obj.file:
            return obj.file.download_url()
        # The virtual "/" root is an unsaved FsNode, so it has no archive.
        if obj.is_directory and obj.pk and not obj._state.adding:
            # Directories are always archived asynchronously, so the URL
            # starts an archive job instead of streaming a file.
            return reverse("download_file", kwargs={"pk": obj.pk})
        return ""

    @staticmethod
    def get_share(obj: FsNode) -> dict[str, str | None] | None:
        """Return public share info for an active share, if any."""
        request = ShareUrlRequestContext.get(None)
        if request is None or not obj.pk:
            return None
        assert isinstance(request, HttpRequest)

        try:
            share: SharedNode = obj.share
        except ObjectDoesNotExist:
            return None

        # Recipients of a personal grant must not see the owner's public link.
        if obj.owner_id is not None and obj.owner_id != request.user.pk:
            return None

        # TODO: convert to nested schema
        return {
            "id": str(share.token),
            "url": get_public_share_url(request, share.token),
            "expires_at": share.expires_at.isoformat() if share.expires_at else None,
            "revoked_at": share.revoked_at.isoformat() if share.revoked_at else None,
        }


class FsNodeItemWithShareSchema(FsNodeItemSchema):
    """FsNode list response item with public share info."""
    share = fields.Method("get_share", dump_only=True, allow_none=True)


class FsNodeCurrentSchema(FsNodeItemSchema):
    """FsNode list response - current node."""
    owner = fields.Method("get_owner", dump_only=True, allow_none=True)
    shared_with_count = fields.Method(
        "get_shared_with_count", dump_only=True, allow_none=True,
    )

    @staticmethod
    def get_shared_with_count(obj: FsNode) -> int | None:
        """Number of recipients with accepted access; owner-only intel."""
        request = ShareUrlRequestContext.get(None)
        user = getattr(request, "user", None) if request is not None else None
        if (
            obj.pk is None
            or obj._state.adding
            or obj.is_symlink
            or user is None
            or not user.is_authenticated
            or obj.owner_id != user.pk
        ):
            return None
        return obj.access_grants.filter(
            state="accepted",
            revoked_at__isnull=True,
        ).count()

    @staticmethod
    def get_owner(obj: FsNode) -> str | None:
        """Owner display name.

        Only exposed to authenticated viewers inside a listing request; the
        anonymous public share pages never see it. For a shared folder link
        the content owner is reported, not the link owner.
        """
        request = ShareUrlRequestContext.get(None)
        user = getattr(request, "user", None) if request is not None else None
        if obj.owner_id is None or user is None or not user.is_authenticated:
            return None
        owner = obj.owner
        if obj.is_symlink and obj.link_target_id and obj.link_target is not None:
            owner = obj.link_target.owner
        return owner.full_name


class FsNodeCurrentWithShareSchema(FsNodeCurrentSchema):
    """FsNode list response current node with public share info."""
    share = fields.Method("get_share", dump_only=True, allow_none=True)


class FsNodeAncestorSchema(Schema):
    """FsNode list response - ancestor breadcrumb item."""
    id = fields.UUID(dump_only=True)
    name = fields.Str(dump_only=True)


class FsNodeListResponseSchema(Schema):
    """FsNode list response."""
    current = fields.Nested(FsNodeCurrentWithShareSchema())
    ancestors = fields.Nested(FsNodeAncestorSchema(), many=True, dump_only=True)
    children = fields.Nested(FsNodeItemWithShareSchema(), many=True)
    next_cursor = fields.Str(dump_only=True, allow_none=True)


# == FsNode create ==


# Cross-platform reserved characters (Windows/NTFS compatible), see AGENTS.md.
RESERVED_NAME_CHARACTERS = frozenset('<>:"/\\|?*')


def _validate_name_characters(value: str) -> None:
    """Reject names with characters that are unsafe across supported platforms.

    Besides the NTFS deny-list, non-printable characters (control chars, tabs,
    bidi overrides) are rejected: no filesystem accepts them as filenames, and
    they would reach archive ZIP entry names verbatim.
    """
    bad = RESERVED_NAME_CHARACTERS.intersection(value) or "".join(
        ch for ch in value if not ch.isprintable()
    )
    if bad:
        raise marshmallow.ValidationError(
            f'Name contains disallowed characters: {" ".join(repr(ch) for ch in sorted(bad))}',
        )


def get_fs_node_name_validator() -> fields.validate.Validator:
    """Validate FsNode.name."""
    # TODO: add OS compatibility settings (maybe user.compat_devices)
    return validate.And(
        validate.Length(min=1, error='Directory name is empty'),
        validate.Length(max=255, error='Name is too long (255 characters max)'),
        validate.NoneOf(('..', '.'), error='Directory name can not be "." or ".."'),
        _validate_name_characters,
    )


class FsNodeCreateByNameRequestSchema(Schema):
    """FsNode create params (UUID identity): parent UUID + name."""
    parent_id = fields.UUID(required=False, allow_none=True, load_default=None)
    name = fields.Str(required=True, validate=get_fs_node_name_validator())


class FsNodeTouchRequestSchema(FsNodeCreateByNameRequestSchema):
    """File upload session params: create or replace an existing file node."""
    replace = fields.Bool(load_default=False)


class FsNodeCopyRequestSchema(Schema):
    """Copy params: destination directory UUID; None means the virtual root."""
    parent_id = fields.UUID(required=False, allow_none=True, load_default=None)


class FsNodeUpdateRequestSchema(Schema):
    """FsNode update params: rename (``name``) or move (``parent_id``)."""
    name = fields.Str(validate=get_fs_node_name_validator())
    # Absent means "do not move"; an explicit null moves to the virtual root.
    parent_id = fields.UUID(allow_none=True)

    @validates_schema
    def validate_update_fields(self, data: dict, **kwargs) -> None:
        """Require exactly one update kind per request."""
        if not data:
            raise marshmallow.ValidationError(
                "Provide either 'name' (rename) or 'parent_id' (move).",
            )
        if "name" in data and "parent_id" in data:
            raise marshmallow.ValidationError(
                "Provide either 'name' (rename) or 'parent_id' (move), not both.",
            )


# == Search ==


class FsNodeSearchParentSchema(Schema):
    """Minimal parent info for search results."""
    id = fields.UUID(dump_only=True)
    name = fields.Str(dump_only=True)


class FsNodeSearchItemSchema(FsNodeItemSchema):
    """FsNode search result item with parent directory name."""
    parent = fields.Method("get_parent", dump_only=True)

    @staticmethod
    def get_parent(obj: FsNode) -> dict[str, typing.Any] | None:
        if obj.parent_id is None:
            return None
        return FsNodeSearchParentSchema().dump(obj.parent)


class FsNodeSearchRequestSchema(Schema):
    """FsNode search query params."""
    q = fields.Str(
        required=True,
        validate=validate.Length(min=1, max=255, error="Query must be 1-255 characters."),
    )
    type = fields.Str(
        required=False,
        validate=validate.OneOf([FsNode.TypeChoices.DIRECTORY, FsNode.TypeChoices.FILE]),
        load_default=None,
    )
    mime_group = fields.Str(
        required=False,
        validate=validate.OneOf([choice[0] for choice in constants.MIME_GROUP_CHOICES]),
        load_default=None,
    )
    modified = fields.Str(
        required=False,
        validate=validate.OneOf([choice[0] for choice in constants.MODIFIED_PRESET_CHOICES]),
        load_default=None,
    )
    modified_after = fields.DateTime(
        required=False,
        load_default=None,
    )
    modified_before = fields.DateTime(
        required=False,
        load_default=None,
    )
    sort = fields.Str(
        required=False,
        load_default=search_service.DEFAULT_SORT,
        validate=validate.OneOf(search_service.SORT_CHOICES),
    )
    order = fields.Str(
        required=False,
        load_default=search_service.DEFAULT_ORDER,
        validate=validate.OneOf(search_service.ORDER_CHOICES),
    )
    limit = fields.Int(
        required=False,
        load_default=search_service.DEFAULT_SEARCH_LIMIT,
        validate=validate.Range(min=1, max=search_service.MAX_SEARCH_LIMIT),
    )
    cursor = fields.Str(
        required=False,
        load_default=None,
        allow_none=True,
        validate=validate.Length(max=search_service._SEARCH_CURSOR_MAX_LENGTH),
    )

    @validates_schema
    def validate_modified(self, data: dict, **kwargs) -> None:
        """Custom range requires at least one bound."""
        if (data.get("modified") == constants.ModifiedPreset.CUSTOM
                and data.get("modified_after") is None and data.get("modified_before") is None):
            raise marshmallow.ValidationError(
                "Provide modified_after or modified_before for a custom range.",
                field_name="modified",
            )


class FsNodeSearchResponseSchema(Schema):
    """FsNode search response."""
    results = fields.Nested(FsNodeSearchItemSchema(), many=True, dump_only=True)
    next_cursor = fields.Str(dump_only=True, allow_none=True)


# == Storage usage ==


class StorageUsageRequestSchema(FsNodeListPaginationRequestSchema):
    """Optional MIME group filter for the storage usage listing."""
    group = fields.Str(
        required=False,
        load_default=None,
        allow_none=True,
        validate=validate.OneOf(
            [choice[0] for choice in constants.MIME_GROUP_CHOICES] + ["other"],
        ),
    )


class StorageUsageFsNodeItemSchema(Schema):
    """Flat item of the storage usage listing."""
    id = fields.UUID(dump_only=True)
    name = fields.Str(dump_only=True)
    type = fields.Str(dump_only=True)
    size = fields.Int(dump_only=True)
    mime_type = fields.Str(dump_only=True)
    created_at = fields.DateTime(dump_only=True)
    modified_at = fields.DateTime(dump_only=True)
    state = fields.Method("get_state", dump_only=True)
    can_purge = fields.Method("get_can_purge", dump_only=True)
    download_url = fields.Method("get_download_url", dump_only=True)

    @staticmethod
    def get_state(obj: FsNode) -> str:
        return storage_usage_service.node_state(obj)

    @staticmethod
    def get_can_purge(obj: FsNode) -> bool:
        return storage_usage_service.can_purge_node(obj)

    @staticmethod
    def get_download_url(obj: FsNode) -> str:
        # Files only here, so the backend answer is always either a URL or "".
        if obj.is_file and obj.file:
            return obj.file.download_url()
        return ""


class StorageUsageTotalsSchema(Schema):
    """Total occupied space of the listing."""
    bytes = fields.Int(dump_only=True)
    files = fields.Int(dump_only=True)


class StorageUsageTypeBucketSchema(Schema):
    """One MIME-group segment of the space breakdown."""
    group = fields.Str(dump_only=True)
    label = fields.Str(dump_only=True)
    bytes = fields.Int(dump_only=True)
    files = fields.Int(dump_only=True)


class StorageUsageStateBucketSchema(Schema):
    """One lifecycle-state segment of the space breakdown."""
    state = fields.Str(dump_only=True)
    label = fields.Str(dump_only=True)
    bytes = fields.Int(dump_only=True)
    files = fields.Int(dump_only=True)


class StorageUsageResponseSchema(Schema):
    """Storage usage response: one page plus the space aggregates."""
    total = fields.Nested(StorageUsageTotalsSchema(), dump_only=True)
    by_type = fields.List(fields.Nested(StorageUsageTypeBucketSchema()), dump_only=True)
    by_state = fields.List(fields.Nested(StorageUsageStateBucketSchema()), dump_only=True)
    results = fields.Nested(StorageUsageFsNodeItemSchema(), many=True, dump_only=True)
    next_cursor = fields.Str(dump_only=True, allow_none=True)


# == Favorites ==


class FavoriteToggleRequestSchema(Schema):
    """Toggle a favourite for a node."""
    node_id = fields.UUID(required=True)


class FavoriteItemSchema(Schema):
    """Favourite list item."""
    id = fields.UUID(dump_only=True)
    created_at = fields.DateTime(dump_only=True)
    fs_node = fields.Nested(FsNodeItemSchema(), dump_only=True)


class FavoriteListResponseSchema(Schema):
    """Favourite list response."""
    favorites = fields.Nested(FavoriteItemSchema(), many=True, dump_only=True)


# == Trash ==

RESTORE_CONFLICT_FAIL = "fail"
RESTORE_CONFLICT_RENAME = "rename"
RESTORE_CONFLICT_CHOICES = (RESTORE_CONFLICT_FAIL, RESTORE_CONFLICT_RENAME)


class TrashEntrySchema(Schema):
    """Trash list item: name, type (icon), the deletion date and sharing info."""
    id = fields.UUID(dump_only=True)
    name = fields.Str(dump_only=True)
    type = fields.Str(dump_only=True)
    trashed_at = fields.DateTime(dump_only=True)
    trash_purge_after = fields.DateTime(dump_only=True)
    owner = fields.Method("get_owner_name", dump_only=True)
    trashed_by = fields.Method("get_trashed_by_name", dump_only=True, allow_none=True)
    is_shared = fields.Method("get_is_shared", dump_only=True)
    can_purge = fields.Method("get_can_purge", dump_only=True)

    @classmethod
    def _viewer(cls) -> User | None:
        request = ShareUrlRequestContext.get(None)
        user = getattr(request, "user", None) if request is not None else None
        if user is not None and user.is_authenticated:
            return user
        return None

    @classmethod
    def get_owner_name(cls, obj: FsNode) -> str:
        return obj.owner.full_name

    @classmethod
    def get_trashed_by_name(cls, obj: FsNode) -> str | None:
        return obj.trashed_by.full_name if obj.trashed_by_id else None

    @classmethod
    def get_is_shared(cls, obj: FsNode) -> bool:
        viewer = cls._viewer()
        return viewer is not None and obj.owner_id != viewer.pk

    @classmethod
    def get_can_purge(cls, obj: FsNode) -> bool:
        viewer = cls._viewer()
        return viewer is not None and obj.owner_id == viewer.pk


class TrashListResponseSchema(Schema):
    """Trash list response."""
    entries = fields.Nested(TrashEntrySchema(), many=True, dump_only=True)


class TrashRestoreRequestSchema(Schema):
    """Trash restore params."""
    on_conflict = fields.Str(
        validate=validate.OneOf(RESTORE_CONFLICT_CHOICES),
        load_default=RESTORE_CONFLICT_FAIL,
    )


class TrashRestoredEntrySchema(Schema):
    """Trash entry restored implicitly (a trashed ancestor of the target)."""
    id = fields.UUID(dump_only=True)
    name = fields.Str(dump_only=True)
    type = fields.Str(dump_only=True)


class TrashRestoreNoticeSchema(Schema):
    """Restore side effect on the way to the original location."""
    type = fields.Str(dump_only=True)
    name = fields.Str(dump_only=True)


class TrashRestoreResponseSchema(Schema):
    """Trash restore response: restored node plus what happened on the way."""
    node = fields.Nested(FsNodeItemSchema(), dump_only=True)
    restored_entries = fields.Nested(TrashRestoredEntrySchema(), many=True, dump_only=True)
    notices = fields.Nested(TrashRestoreNoticeSchema(), many=True, dump_only=True)
