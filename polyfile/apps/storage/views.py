import uuid

from django.contrib.auth.decorators import login_not_required, login_required
from django.http import (
    HttpResponse,
    HttpResponseRedirect,
    JsonResponse,
    response,
)
from django.http.response import HttpResponseBase
from django.shortcuts import render
from django.urls import reverse
from django.utils.translation import gettext as _
from django.views.decorators.csrf import csrf_exempt, ensure_csrf_cookie
from django_hint import RequestType

from polyfile.apps.quota import services as quota_services
from polyfile.apps.storage import (
    archive,
    archive_delivery,
    schemas,
    services,
    upload_service,
)
from polyfile.apps.storage.decorators import catch_storage_exceptions
from polyfile.apps.storage.models import FsNode, FsNodeArchiveJob, TempUpload
from polyfile.core import exceptions
from polyfile.core.exceptions import NotFound


def _archive_error_response(request: RequestType, exc: exceptions.HttpException) -> HttpResponse:
    return render(
        request,
        "storage/archive_error.html",
        status=exc.status_code,
        context={"message": exc.detail},
    )


@login_required
@catch_storage_exceptions
def download_file_view(
    request: RequestType,
    pk: uuid.UUID,
) -> HttpResponseBase:
    """Download a file synchronously or start a directory archive job."""
    try:
        fs_node: FsNode = FsNode.active.get(id=pk)
    except FsNode.DoesNotExist:
        raise NotFound('File not found')

    if fs_node.is_symlink:
        # A link is always a directory: archive its target, not the (empty)
        # link row.
        try:
            fs_node = fs_node.link_target
        except FsNode.DoesNotExist:
            raise NotFound('File not found')
        if fs_node is None:
            raise NotFound('File not found')

    if fs_node.is_directory:
        job = archive.create_archive_job(request.user, fs_node)
        status_url = request.build_absolute_uri(
            reverse("archive_job_status", kwargs={"job_id": job.pk})
        )
        file_url = request.build_absolute_uri(
            reverse("archive_job_file", kwargs={"job_id": job.pk})
        )

        if request.GET.get("format", "").lower() == "json":
            return archive_delivery.accepted_response(
                job,
                status_url=status_url,
                file_url=file_url,
            )

        redirect_response = HttpResponseRedirect(
            reverse("archive_job_wait", kwargs={"job_id": job.pk})
        )
        redirect_response.status_code = 303
        return redirect_response

    # Use the new service to handle serving and permission checks
    return services.serve_file(
        request=request,
        fs_node=fs_node,
        skip_permission_check=False,
    )


@login_required
@ensure_csrf_cookie
@catch_storage_exceptions
def editor_view(request: RequestType, node_id: uuid.UUID) -> HttpResponse:
    """Standalone page for viewing and editing one active file node."""
    try:
        fs_node: FsNode = FsNode.active.get(id=node_id)
    except FsNode.DoesNotExist:
        raise NotFound('File not found')

    if not fs_node.is_file:
        # Directories and symlinks have nothing to edit; answer the same 404
        # as a missing node so their existence stays private.
        raise NotFound('File not found')

    if not services.has_download_access(request.user, fs_node):
        # 403, like the download endpoint: the node may exist behind a grant
        # the actor cannot use.
        raise exceptions.PermissionDenied(_('You do not have access to this file'))

    return render(
        request,
        "storage/editor.html",
        context={
            "editor_data": {
                "node_id": str(fs_node.pk),
                "name": fs_node.name,
                "size": fs_node.size,
                "download_url": fs_node.file.download_url(),
            },
        },
    )


@login_required
def archive_job_wait_view(
    request: RequestType,
    job_id: uuid.UUID,
) -> HttpResponse:
    """HTML page that waits for an archive and redirects to the ZIP."""
    try:
        job, _root = archive_delivery.get_archive_job_for_owner(
            request.user,
            job_id,
        )
        archive_delivery.expire_if_needed(job)
    except exceptions.HttpException as exc:
        return _archive_error_response(request, exc)

    status_url = reverse("archive_job_status", kwargs={"job_id": job.pk})
    file_url = reverse("archive_job_file", kwargs={"job_id": job.pk})

    if job.status == FsNodeArchiveJob.Status.READY:
        redirect_response = HttpResponseRedirect(file_url)
        redirect_response.status_code = 303
        return redirect_response

    if job.status in (
        FsNodeArchiveJob.Status.FAILED,
        FsNodeArchiveJob.Status.CANCELLED,
        FsNodeArchiveJob.Status.EXPIRED,
    ):
        return render(
            request,
            "storage/archive_error.html",
            status=exceptions.ArchiveUnavailable.status_code,
            context={
                "message": job.last_error or "The archive is no longer available.",
            },
        )

    return render(
        request,
        "storage/archive_wait.html",
        context={
            "job": job,
            "status_url": status_url,
            "file_url": file_url,
            "retry_after": archive_delivery.get_retry_after(),
        },
    )


@login_required
@catch_storage_exceptions
def archive_job_status_view(
    request: RequestType,
    job_id: uuid.UUID,
) -> HttpResponse:
    """JSON status endpoint used by the waiting page and API clients."""
    job, _root = archive_delivery.get_archive_job_for_owner(
        request.user,
        job_id,
    )
    archive_delivery.expire_if_needed(job)

    return archive_delivery.status_response(
        job,
        status_url=request.build_absolute_uri(
            reverse("archive_job_status", kwargs={"job_id": job.pk})
        ),
        file_url=request.build_absolute_uri(
            reverse("archive_job_file", kwargs={"job_id": job.pk})
        ),
    )


@login_required
@catch_storage_exceptions
def archive_job_file_view(
    request: RequestType,
    job_id: uuid.UUID,
) -> HttpResponseBase:
    """Serve a ready archive, or ask the client to retry while it is built."""
    job, _root = archive_delivery.get_archive_job_for_owner(
        request.user,
        job_id,
    )
    archive_delivery.expire_if_needed(job)

    status_url = request.build_absolute_uri(
        reverse("archive_job_status", kwargs={"job_id": job.pk})
    )
    file_url = request.build_absolute_uri(
        reverse("archive_job_file", kwargs={"job_id": job.pk})
    )

    if job.status in (
        FsNodeArchiveJob.Status.PENDING,
        FsNodeArchiveJob.Status.RUNNING,
    ):
        return archive_delivery.accepted_response(
            job,
            status_url=status_url,
            file_url=file_url,
        )

    if job.status != FsNodeArchiveJob.Status.READY:
        raise exceptions.ArchiveUnavailable(
            detail=job.last_error or "The archive is no longer available.",
        )

    return archive_delivery.serve_archive(
        job,
        head=request.method == "HEAD",
    )


@login_not_required
@csrf_exempt
@catch_storage_exceptions
def upload_file_view(request: RequestType, token: str) -> JsonResponse:
    """
    Upload file.

    User is authenticated with `token`, login not required.
    """
    try:
        temp_upload: TempUpload = TempUpload.objects.select_related('fs_node').get(
            token=token,
            fs_node__deleted_at__isnull=True,
            # The node may have been moved to the trash or retained as
            # scaffolding while the upload was pending.
            fs_node__trashed_at__isnull=True,
            fs_node__trash_retained_at__isnull=True,
        )
    except TempUpload.DoesNotExist:
        raise NotFound('Upload not found')  # TODO: specify/translate error text

    # Claim the session before streaming a single byte. A parallel request
    # carrying the same token (retry, second tab) must not start a second
    # pass over the node: double quota charge and shared object writes. The
    # gate is an atomic conditional UPDATE — row locks are unavailable on
    # SQLite, and this pattern works on every backend.
    claimed = TempUpload.objects.filter(
        pk=temp_upload.pk,
        status=TempUpload.Status.UPLOADING,
    ).update(status=TempUpload.Status.PROCESSING)
    if not claimed:
        # Only a PROCESSING row means "already in progress"; a consumed or
        # failed session looks like an unknown token to the client.
        if temp_upload.status == TempUpload.Status.PROCESSING:
            raise exceptions.UploadInProgressConflict(
                detail="An upload with this token is already in progress.",
            )
        raise NotFound('Upload not found')  # TODO: specify/translate error text

    # Early rejection: when the declared body length alone exceeds the
    # per-file limit, fail before streaming. ``Content-Length`` is still not
    # trusted for accounting — ``save_upload`` counts the received bytes.
    declared_length = request.META.get("CONTENT_LENGTH")
    try:
        declared_size = int(declared_length) if declared_length else None
    except (TypeError, ValueError):
        declared_size = None

    try:
        if declared_size is not None:
            quota_services.check_file_size(temp_upload.fs_node.owner, declared_size)
        upload_service.save_upload(
            fs_node=temp_upload.fs_node,
            request=request,
        )
    except exceptions.HttpException:
        # Quota rejections (413/507) end the session: it stops counting
        # towards the concurrent-upload limit instead of lingering as UPLOADING.
        temp_upload.status = TempUpload.Status.FAILED
        temp_upload.save(update_fields=("status",))
        raise
    except Exception:  # release the claim for a client retry; re-raise unchanged
        TempUpload.objects.filter(
            pk=temp_upload.pk,
            status=TempUpload.Status.PROCESSING,
        ).update(status=TempUpload.Status.UPLOADING)
        raise

    # Mark TempUpload as complete
    temp_upload.mark_complete()

    return response.JsonResponse(schemas.FsNodeItemSchema().dump(temp_upload.fs_node))
