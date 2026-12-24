"""Shared constants for the storage app."""

from django.db.models import Q

# Restore conflict modes accepted by ``trash_service.restore_fs_node`` and the
# trash restore request schema.
RESTORE_CONFLICT_FAIL = "fail"
RESTORE_CONFLICT_RENAME = "rename"
RESTORE_CONFLICT_CHOICES = (RESTORE_CONFLICT_FAIL, RESTORE_CONFLICT_RENAME)


# Group names for the search MIME-type filter. Each group maps to either a
# list of exact MIME types or a queryset filter built from Q objects.
class MimeGroup:
    DOCUMENTS = "documents"
    SPREADSHEETS = "spreadsheets"
    PRESENTATIONS = "presentations"
    IMAGES = "images"
    AUDIO = "audio"
    VIDEO = "video"
    ARCHIVES = "archives"


MIME_GROUP_CHOICES = (
    (MimeGroup.DOCUMENTS, "Documents"),
    (MimeGroup.SPREADSHEETS, "Spreadsheets"),
    (MimeGroup.PRESENTATIONS, "Presentations"),
    (MimeGroup.IMAGES, "Images"),
    (MimeGroup.AUDIO, "Audio"),
    (MimeGroup.VIDEO, "Video"),
    (MimeGroup.ARCHIVES, "Archives"),
)


def mime_group_filter(group: str) -> Q:
    """Return a Q object matching the MIME types for ``group``."""
    if group == MimeGroup.DOCUMENTS:
        return Q(
            mime_type__in=(
                "application/pdf",
                "application/msword",
                "application/vnd.oasis.opendocument.text",
            ),
        ) | Q(
            mime_type__startswith="application/vnd.openxmlformats-officedocument.wordprocessingml",
        ) | Q(
            mime_type__startswith="application/vnd.oasis.opendocument.text",
        )
    if group == MimeGroup.SPREADSHEETS:
        return Q(
            mime_type__in=(
                "application/vnd.ms-excel",
                "application/vnd.oasis.opendocument.spreadsheet",
            ),
        ) | Q(
            mime_type__startswith="application/vnd.openxmlformats-officedocument.spreadsheetml",
        ) | Q(
            mime_type__startswith="application/vnd.oasis.opendocument.spreadsheet",
        )
    if group == MimeGroup.PRESENTATIONS:
        return Q(
            mime_type__in=(
                "application/vnd.ms-powerpoint",
                "application/vnd.oasis.opendocument.presentation",
            ),
        ) | Q(
            mime_type__startswith="application/vnd.openxmlformats-officedocument.presentationml",
        ) | Q(
            mime_type__startswith="application/vnd.oasis.opendocument.presentation",
        )
    if group == MimeGroup.IMAGES:
        return Q(mime_type__startswith="image/")
    if group == MimeGroup.AUDIO:
        return Q(mime_type__startswith="audio/")
    if group == MimeGroup.VIDEO:
        return Q(mime_type__startswith="video/")
    if group == MimeGroup.ARCHIVES:
        return Q(
            mime_type__in=(
                "application/zip",
                "application/x-rar-compressed",
                "application/x-7z-compressed",
                "application/gzip",
                "application/x-tar",
                "application/x-bzip2",
                "application/x-xz",
            ),
        )
    raise ValueError(f"Unknown mime group: {group}")


# Preset names for the search ``modified`` filter.
class ModifiedPreset:
    TODAY = "today"
    LAST_7_DAYS = "7d"
    LAST_30_DAYS = "30d"
    THIS_YEAR = "this_year"
    LAST_YEAR = "last_year"
    CUSTOM = "custom"


MODIFIED_PRESET_CHOICES = (
    (ModifiedPreset.TODAY, "Today"),
    (ModifiedPreset.LAST_7_DAYS, "Last 7 days"),
    (ModifiedPreset.LAST_30_DAYS, "Last 30 days"),
    (ModifiedPreset.THIS_YEAR, "This year"),
    (ModifiedPreset.LAST_YEAR, "Last year"),
    (ModifiedPreset.CUSTOM, "Custom range"),
)
