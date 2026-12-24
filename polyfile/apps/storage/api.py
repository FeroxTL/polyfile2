import uuid

import marshmallow
from django import http
from django.conf import settings
from django.urls import reverse
from django_hint import RequestType

from polyfile.apps.accounts.models import User
from polyfile.apps.quota import services as quota_services
from polyfile.apps.storage import (
    favorites_service,
    preview_service,
    schemas,
    search_service,
    storage_usage_service,
    trash_service,
)
from polyfile.apps.storage.copy_service import copy_fs_node
from polyfile.apps.storage.models import FsNode, FsNodeDeletionJob, TempUpload
from polyfile.apps.storage.node_access import get_node_access
from polyfile.apps.storage.trash_service import (
    empty_trash,
    purge_trash_entry,
    restore_fs_node,
    trash_fs_node,
)
from polyfile.apps.storage.utils import (
    create_fs_node,
    get_fs_node_with_children,
    get_fs_node_with_children_by_id,
    move_fs_node,
    remove_fs_node,
    rename_fs_node,
)
from polyfile.core import exceptions
from polyfile.core.api import BaseApiView
from polyfile.core.http import json_error_response
from polyfile.core.rest.generics import CreateApiView


class FsNodeListApiView(BaseApiView):
    serializer_class = schemas.FsNodeUpdateRequestSchema

    @staticmethod
    def get(request: RequestType, node_id: uuid.UUID | None = None) -> http.HttpResponse:
        """Retrieve FsNode (file/directory) by UUID or path and one page of its children."""
        assert request.user.is_authenticated and isinstance(request.user, User)

        # The UUID route addresses the node directly, so it does not accept `path`.
        schema = (
            schemas.FsNodeListPaginationRequestSchema()
            if node_id is not None
            else schemas.FsNodeListRequestSchema()
        )
        try:
            params = schema.load(request.GET)
        except marshmallow.ValidationError as e:
            raise exceptions.FieldValidationError(detail=e.messages)

        page_params = {
            "limit": params["limit"],
            "cursor": params["cursor"],
            "sort": params["sort"],
            "order": params["order"],
        }

        if node_id is not None:
            fs_node_with_children = get_fs_node_with_children_by_id(
                user=request.user,
                node_id=node_id,
                **page_params,
            )
        else:
            fs_node_with_children = get_fs_node_with_children(
                user=request.user,
                path=params['path'],
                **page_params,
            )

        with schemas.ShareUrlRequestContext(request):
            data = schemas.FsNodeListResponseSchema().dump(fs_node_with_children)
        return http.JsonResponse(data=data)

    @classmethod
    def patch(cls, request: RequestType, node_id: uuid.UUID | None = None) -> http.HttpResponse:
        """Rename an FsNode (``name``) or move it (``parent_id``) by UUID."""
        assert request.user.is_authenticated and isinstance(request.user, User)

        if node_id is None:
            raise exceptions.BadRequest("node_id is required")

        params = cls.load_params(request)
        if "parent_id" in params:
            fs_node = move_fs_node(
                user=request.user,
                node_id=node_id,
                parent_id=params["parent_id"],
            )
        else:
            fs_node = rename_fs_node(
                user=request.user,
                node_id=node_id,
                name=params["name"],
            )
        return cls.json_response(schemas.FsNodeItemSchema().dump(fs_node))

    @staticmethod
    def delete(request: RequestType, node_id: uuid.UUID | None = None) -> http.HttpResponse:
        """Move FsNode to the trash by default; permanently with ``?permanent=true``."""
        assert request.user.is_authenticated and isinstance(request.user, User)

        if node_id is None:
            raise exceptions.BadRequest("node_id is required")

        if request.GET.get("permanent", "").lower() in ("true", "1", "yes"):
            job = remove_fs_node(user=request.user, node_id=node_id)
            return http.JsonResponse(
                data={"job_id": str(job.pk), "status": job.status},
                status=202,
            )

        fs_node = trash_fs_node(user=request.user, node_id=node_id)
        with schemas.ShareUrlRequestContext(request):
            data = schemas.TrashEntrySchema().dump(fs_node)
        return http.JsonResponse(
            data=data,
            status=200,
        )


class FsNodeSearchApiView(BaseApiView):
    """Search active FsNodes by name substring with optional filters."""

    serializer_class = schemas.FsNodeSearchRequestSchema

    @staticmethod
    def get(request: RequestType) -> http.HttpResponse:
        """Return a page of FsNodes matching the search query."""
        assert request.user.is_authenticated and isinstance(request.user, User)

        try:
            params = schemas.FsNodeSearchRequestSchema().load(request.GET)
        except marshmallow.ValidationError as e:
            raise exceptions.FieldValidationError(detail=e.messages)

        results, next_cursor = search_service.search_fs_nodes(
            user=request.user,
            query=params["q"],
            node_type=params.get("type"),
            mime_group=params.get("mime_group"),
            modified_preset=params.get("modified"),
            modified_after=params.get("modified_after"),
            modified_before=params.get("modified_before"),
            sort=params["sort"],
            order=params["order"],
            limit=params["limit"],
            cursor=params.get("cursor"),
        )

        with schemas.ShareUrlRequestContext(request):
            data = schemas.FsNodeSearchResponseSchema().dump({
                "results": results,
                "next_cursor": next_cursor,
            })
        return http.JsonResponse(data=data)


class StorageUsageApiView(BaseApiView):
    """Flat list of the user's files across all lifecycle states, with aggregates."""

    serializer_class = schemas.FsNodeListPaginationRequestSchema

    @staticmethod
    def get(request: RequestType) -> http.HttpResponse:
        """Return one page of the listing plus the storage space breakdown."""
        assert request.user.is_authenticated and isinstance(request.user, User)

        try:
            params = schemas.StorageUsageRequestSchema().load(request.GET)
        except marshmallow.ValidationError as e:
            raise exceptions.FieldValidationError(detail=e.messages)

        rows, next_cursor = storage_usage_service.list_storage_files(
            user=request.user,
            sort=params["sort"],
            order=params["order"],
            limit=params["limit"],
            cursor=params.get("cursor"),
            group=params.get("group"),
        )
        aggregates = storage_usage_service.storage_aggregates(request.user)

        return http.JsonResponse(data=schemas.StorageUsageResponseSchema().dump({
            **aggregates,
            "results": rows,
            "next_cursor": next_cursor,
        }))


class FavoritesListApiView(BaseApiView):
    """List the current user's favourite files and directories."""

    @staticmethod
    def get(request: RequestType) -> http.HttpResponse:
        assert request.user.is_authenticated and isinstance(request.user, User)

        favorites = list(favorites_service.list_favorites(request.user))
        return http.JsonResponse(
            schemas.FavoriteListResponseSchema().dump({"favorites": favorites}),
        )


class FavoriteToggleApiView(BaseApiView):
    """Add or remove a node from the current user's favourites."""

    serializer_class = schemas.FavoriteToggleRequestSchema

    @classmethod
    def post(cls, request: RequestType) -> http.HttpResponse:
        assert request.user.is_authenticated and isinstance(request.user, User)

        params = cls.load_params(request)
        favorited, favorite = favorites_service.toggle_favorite(
            request.user,
            params["node_id"],
        )
        return cls.json_response({
            "favorited": favorited,
            "favorite": (
                schemas.FavoriteItemSchema().dump(favorite)
                if favorite is not None
                else None
            ),
        })


class FsNodePreviewApiView(BaseApiView):
    """Serve a cached preview image (WebP) for an owned FsNode.

    Previews are generated lazily on first request and cached on a local disk
    (see ``preview_service``). Responses carry a strong ETag (the content
    fingerprint) so renames/moves keep the cache valid.
    """

    @staticmethod
    def get(request: RequestType, node_id: uuid.UUID, variant: str) -> http.HttpResponseBase:
        assert request.user.is_authenticated and isinstance(request.user, User)

        if not settings.POLYFILE_PREVIEW_ENABLED:
            raise exceptions.NotFound('Preview disabled.')

        if variant not in preview_service.PREVIEW_VARIANTS:
            raise exceptions.NotFound('Preview variant not found.')

        try:
            access = get_node_access(request.user, node_id)
        except FsNode.DoesNotExist:
            raise exceptions.NotFound('Preview not found.')

        fs_node = access.node
        try:
            response = preview_service.preview_response(request, fs_node, variant)
        except preview_service.PreviewNotReady as exc:
            response = json_error_response(exc, detail=exc.description)
            response["Retry-After"] = str(preview_service.PREVIEW_RETRY_AFTER_SECONDS)
            response["Cache-Control"] = "no-store"
            return response
        if response is None:
            raise exceptions.NotFound('Preview not found.')
        return response


class FsNodeDeletionJobStatusApiView(BaseApiView):
    @staticmethod
    def get(request: RequestType, job_id: uuid.UUID) -> http.HttpResponse:
        assert request.user.is_authenticated and isinstance(request.user, User)
        try:
            job = FsNodeDeletionJob.objects.get(pk=job_id, owner=request.user)
        except FsNodeDeletionJob.DoesNotExist:
            raise exceptions.NotFound("Deletion job not found")

        return http.JsonResponse(
            data={
                "job_id": str(job.pk),
                "status": job.status,
                "total_nodes": job.total_nodes,
                "processed_nodes": job.processed_nodes,
                "last_error": job.last_error,
                "created_at": job.created_at,
                "finished_at": job.finished_at,
            }
        )


class FsNodeCreateApiView(CreateApiView):
    """Base view for FsNode creation endpoints (directory or file)."""

    serializer_class = schemas.FsNodeCreateByNameRequestSchema
    fs_node_type: FsNode.TypeChoices

    @classmethod
    def create_node(cls, request: RequestType) -> FsNode:
        """Create an FsNode of ``fs_node_type`` from the JSON body params."""
        assert request.user.is_authenticated and isinstance(request.user, User)

        params = cls.load_params(request)
        return create_fs_node(
            user=request.user,
            parent_id=params["parent_id"],
            name=params["name"],
            fs_node_type=cls.fs_node_type,
            replace=bool(params.get("replace", False)),
        )

    @classmethod
    def create(cls, request: RequestType) -> dict:
        """Create an FsNode and return its serialized item."""
        return schemas.FsNodeItemSchema().dump(cls.create_node(request))


class FsNodeCopyApiView(BaseApiView):
    """Copy a node (with its subtree) into the caller's tree."""

    serializer_class = schemas.FsNodeCopyRequestSchema

    @classmethod
    def post(cls, request: RequestType, node_id: uuid.UUID) -> http.JsonResponse:
        """Copy the node; ``parent_id`` defaults to the caller's root."""
        assert request.user.is_authenticated and isinstance(request.user, User)

        try:
            params = cls.load_params(request)
        except marshmallow.ValidationError as e:
            raise exceptions.FieldValidationError(detail=e.messages)

        copy = copy_fs_node(
            user=request.user,
            node_id=node_id,
            parent_id=params["parent_id"],
        )
        return cls.json_response(
            schemas.FsNodeItemSchema().dump(copy),
            status=201,
        )


class FsNodeMkdirApiView(FsNodeCreateApiView):
    """Create FsNode(type=directory)."""
    fs_node_type = FsNode.TypeChoices.DIRECTORY


class FsNodeTouchApiView(FsNodeCreateApiView):
    """Create or replace FsNode(type=file)."""
    serializer_class = schemas.FsNodeTouchRequestSchema
    fs_node_type = FsNode.TypeChoices.FILE

    @classmethod
    def post(cls, request: RequestType) -> http.JsonResponse:
        """Create FsNode(type=file) and start a fresh TempUpload session."""
        fs_node = cls.create_node(request)
        # The node is excluded: re-touching it refreshes its own session and
        # must not count against the concurrent-upload limit.
        quota_services.check_concurrent_uploads(
            request.user,
            exclude_node_id=fs_node.pk,
        )
        temp_upload, _ = TempUpload.objects.update_or_create(
            fs_node=fs_node,
            defaults={
                "token": uuid.uuid4(),
                "status": TempUpload.Status.UPLOADING,
                "completed_on": None,
            },
        )

        return cls.json_response({
            **schemas.FsNodeItemSchema().dump(fs_node),
            "upload_url": reverse("upload_file", kwargs={"token": temp_upload.token}),
        })


class TrashListApiView(BaseApiView):
    @staticmethod
    def get(request: RequestType) -> http.HttpResponse:
        """List the user's visible trash entries, newest first."""
        assert request.user.is_authenticated and isinstance(request.user, User)

        with schemas.ShareUrlRequestContext(request):
            data = schemas.TrashListResponseSchema().dump({
                "entries": trash_service.get_trash_roots(request.user),
            })
        return http.JsonResponse(data=data)


class TrashEntryApiView(BaseApiView):
    @staticmethod
    def delete(request: RequestType, entry_id: uuid.UUID) -> http.HttpResponse:
        """Permanently remove a trash entry (nested entries stay in the trash)."""
        assert request.user.is_authenticated and isinstance(request.user, User)

        job = purge_trash_entry(user=request.user, entry_id=entry_id)
        return http.JsonResponse(
            data={"job_id": str(job.pk), "status": job.status},
            status=202,
        )


class TrashEntryRestoreApiView(BaseApiView):
    serializer_class = schemas.TrashRestoreRequestSchema

    @classmethod
    def post(cls, request: RequestType, entry_id: uuid.UUID) -> http.HttpResponse:
        """Restore a trash entry to its original location."""
        assert request.user.is_authenticated and isinstance(request.user, User)

        try:
            params = cls.load_params(request)
        except marshmallow.ValidationError as e:
            raise exceptions.FieldValidationError(detail=e.messages)

        result = restore_fs_node(
            user=request.user,
            entry_id=entry_id,
            on_conflict=params["on_conflict"],
        )
        data = schemas.TrashRestoreResponseSchema().dump({
            "node": result.node,
            "restored_entries": result.restored_entries,
            "notices": result.notices,
        })
        return http.JsonResponse(data=data)


class TrashEmptyApiView(BaseApiView):
    @staticmethod
    def post(request: RequestType) -> http.HttpResponse:
        """Purge every visible trash entry of the user."""
        assert request.user.is_authenticated and isinstance(request.user, User)

        jobs = empty_trash(user=request.user)
        return http.JsonResponse(
            data={"job_ids": [str(job.pk) for job in jobs]},
            status=202,
        )
