import typing

from django.utils.translation import gettext as _


class HttpException(Exception):
    """Base HTTP exception."""
    status_code: int = 500
    error_code: str = 'unknown'
    description: str = _('A server error occurred.')

    def __init__(self, detail: typing.Any = None, extra: dict[str, typing.Any] | None = None) -> None:
        self.detail: typing.Any = detail or self.description
        self.extra: dict[str, typing.Any] = extra or {}

    def __str__(self) -> str:
        return f'{self.error_code}: {self.description}'


class NotFound(HttpException):
    """Resource not found."""
    status_code = 404
    error_code = 'NotFound'
    description = _('Not found.')


class BadRequest(HttpException):
    """Malformed request (e.g. invalid JSON body)."""
    status_code = 400
    error_code = 'BadRequest'
    description = _('Bad request.')


class Unauthorized(HttpException):
    """Unauthorized request."""
    status_code = 401
    error_code = 'Unauthorized'
    description = _('Authentication credentials were not provided.')


class PermissionDenied(HttpException):
    """No permissions to perform action."""
    status_code = 403
    error_code = 'PermissionDenied'
    description = _('You do not have permission to perform this action.')


class TooManyRequests(HttpException):
    """Too many requests (rate limit or brute-force lockout)."""
    status_code = 429
    error_code = 'TooManyRequests'
    description = _('Too many requests. Please try again later.')


class FieldValidationError(HttpException):
    # TODO: remove?
    status_code = 400
    error_code = 'FieldValidationError'
    description = _('Error validating fields.')


class InvalidUserStorageError(HttpException):
    status_code = 400
    error_code = 'InvalidUserStorageError'
    description = _('User does not have storage.')


class InvalidFsNodeName(HttpException):
    status_code = 400
    error_code = 'InvalidFsNodeName'
    description = _('Invalid file or directory name')


class FsNodeNotFoundError(HttpException):
    status_code = 404
    error_code = 'FsNodeNotFoundError'
    description = _('No such file or directory.')


class FsNodeIsNotADirectoryError(HttpException):
    status_code = 409
    error_code = 'NotADirectoryError'
    description = _('Target path is not not a directory.')


class FsNodeMoveError(HttpException):
    """The requested move would create an invalid tree."""

    status_code = 400
    error_code = "FsNodeMoveError"
    description = _("Cannot move the node.")


class FsNodeExistsError(HttpException):
    status_code = 409
    error_code = 'FsNodeExistsError'
    description = _('Target object already exists.')


class ArchiveLimitExceeded(HttpException):
    """Directory archive exceeds the configured file or byte limit."""

    status_code = 413
    error_code = 'ArchiveLimitExceeded'
    description = _('The directory is too large to archive.')


class ArchiveSnapshotConflict(HttpException):
    """The directory changed while its archive snapshot was being created."""

    status_code = 409
    error_code = 'ArchiveSnapshotConflict'
    description = _('The directory changed during snapshot creation.')


class UploadInProgressConflict(HttpException):
    """A second upload for the same token raced an in-flight one."""

    status_code = 409
    error_code = "UploadInProgressConflict"
    description = _("An upload with this token is already in progress.")


class ArchiveUnavailable(HttpException):
    """The archive is gone, expired or belongs to a deleted directory."""

    status_code = 410
    error_code = 'ArchiveUnavailable'
    description = _('The archive is no longer available.')


class QuotaExceeded(HttpException):
    """The user exceeded a storage quota dimension."""

    status_code = 507
    error_code = 'QuotaExceeded'
    description = _('Storage quota exceeded.')


class FileTooLarge(HttpException):
    """A single file exceeds the per-file size limit."""

    status_code = 413
    error_code = 'FileTooLarge'
    description = _('File is too large.')


class TooManyConcurrentUploads(HttpException):
    """The user has too many simultaneous upload sessions."""

    status_code = 429
    error_code = 'TooManyConcurrentUploads'
    description = _('Too many concurrent uploads.')
