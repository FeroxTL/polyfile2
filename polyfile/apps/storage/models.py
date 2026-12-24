import typing
import uuid

from django.conf import settings
from django.db import models
from django.db.models import Q
from django.utils.timezone import now
from django.utils.translation import gettext as _
from django_hint import StandardModelType

from polyfile.apps.storage import model_fields
from polyfile.apps.storage.storage_objects import StorageObjectRef


class BackgroundJob(models.Model):
    """Abstract base for background job queues (node deletion and directory archive).

    Both queues share the same polling mechanics: status, attempt counters,
    lock fields and the schedule timestamp. Terminal statuses differ per queue
    (``DONE``/``TIMEOUT`` vs ``READY``/``EXPIRED``), so each concrete model
    declares its own ``Status`` enum and overrides the ``status`` field with it.
    """

    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        RUNNING = "running", "Running"
        FAILED = "failed", "Failed"
        CANCELLED = "cancelled", "Cancelled"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    status = models.CharField(max_length=16, choices=Status, default=Status.PENDING, db_index=True)
    attempts = models.PositiveSmallIntegerField(default=0)
    scheduled_at = models.DateTimeField(default=now, db_index=True)
    locked_until = models.DateTimeField(null=True, blank=True, db_index=True)
    locked_by = models.CharField(max_length=255, blank=True)
    last_error = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    # Snapshot of the subtree root this job operates on. Deletion jobs remove
    # the root row itself, so the job keeps its identity for status reporting.
    root_node_uuid = models.UUIDField(db_index=True)
    root_node_name = models.CharField(max_length=255)

    class Meta:
        abstract = True


class FsNodeDeletionJob(BackgroundJob, StandardModelType['FsNodeDeletionJob']):
    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        RUNNING = "running", "Running"
        DONE = "done", "Done"
        FAILED = "failed", "Failed"
        TIMEOUT = "timeout", "Timeout"
        CANCELLED = "cancelled", "Cancelled"

    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    status = models.CharField(max_length=16, choices=Status, default=Status.PENDING, db_index=True)
    total_nodes = models.PositiveIntegerField(default=0)
    processed_nodes = models.PositiveIntegerField(default=0)

    class Meta:
        verbose_name = "Node deletion job"
        verbose_name_plural = "Node deletion jobs"

    owner_id: int | None

    def __str__(self) -> str:
        return f"DeletionJob {self.pk} ({self.status})"


class PendingObjectDeletion(models.Model, StandardModelType["PendingObjectDeletion"]):
    """Durable outbox entry for physical objects whose DB rows are already deleted."""

    storage_key = models.CharField(max_length=64, db_index=True)
    object_key = models.CharField(max_length=255)
    node_uuid = models.UUIDField(null=True, blank=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    attempts = models.PositiveSmallIntegerField(default=0)
    last_error = models.TextField(blank=True)

    class Meta:
        verbose_name = "Pending object deletion"
        verbose_name_plural = "Pending object deletions"
        constraints = [
            models.UniqueConstraint(
                fields=["storage_key", "object_key"],
                name="uniq_pending_object_deletion",
            ),
        ]

    def __str__(self) -> str:
        return f"PendingObjectDeletion {self.storage_key}:{self.object_key}"

    @property
    def storage_object(self) -> StorageObjectRef:
        """Return the physical object this outbox row must delete."""
        return StorageObjectRef(self.storage_key, self.object_key)


class PreviewEntry(models.Model, StandardModelType["PreviewEntry"]):
    """Index of generated preview files stored in a preview backend.

    Previews are content-addressed and regenerable: the row is only a cache
    index used for cleanup (TTL/LRU) and for locating the object in the
    backend that produced it.
    """

    content_key = models.CharField(max_length=64)
    variant = models.CharField(max_length=16)
    size = models.PositiveBigIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    last_accessed_at = models.DateTimeField(default=now, db_index=True)
    backend = models.CharField(max_length=255, default="local", db_index=True)

    class Meta:
        verbose_name = "Preview entry"
        verbose_name_plural = "Preview entries"
        constraints = [
            models.UniqueConstraint(
                fields=["content_key", "variant"],
                name="uniq_preview_entry",
            ),
        ]

    def __str__(self) -> str:
        return f"Preview {self.variant}:{self.content_key} ({self.backend})"


class PreviewGenerationLease(models.Model, StandardModelType["PreviewGenerationLease"]):
    """Cross-host single-flight lease for one preview key/variant pair."""

    content_key = models.CharField(max_length=64)
    variant = models.CharField(max_length=16)
    token = models.UUIDField(default=uuid.uuid4)
    expires_at = models.DateTimeField(db_index=True)

    class Meta:
        verbose_name = "Preview generation lease"
        verbose_name_plural = "Preview generation leases"
        constraints = [
            models.UniqueConstraint(
                fields=["content_key", "variant"],
                name="uniq_preview_generation_lease",
            ),
        ]

    def __str__(self) -> str:
        return f"PreviewLease {self.variant}:{self.content_key}"


class AbstractFsNode(models.Model, StandardModelType['AbstractFsNode']):
    """Base fields for ancestors."""
    # Real DB column that stores the object key inside the selected storage.
    # Historically this column is named ``file`` in the database.
    object_key = models.CharField(
        verbose_name="Object key",
        max_length=1024,
        blank=True,
        db_column="file",
    )
    # Synthetic composite attribute backed by ``storage_key`` + ``object_key``.
    file = model_fields.FileRefField(
        storage_key_field="storage_key",
        object_key_field="object_key",
        verbose_name="File",
        blank=True,
    )
    storage_key = models.CharField(
        verbose_name="Storage",
        max_length=64,
        db_index=True,
    )
    owner = models.ForeignKey(
        to=settings.AUTH_USER_MODEL,
        verbose_name="Owner",
        on_delete=models.PROTECT,
    )
    mime_type = models.CharField(
        verbose_name="Mimetype",
        max_length=256,
        blank=True,
        editable=False,
    )
    md5 = models.CharField(
        verbose_name="md5",
        max_length=32,
        blank=True,
        editable=False,
    )
    modified_at = models.DateTimeField(
        verbose_name="Date update",
        auto_now=True,
    )

    class Meta:
        abstract = True

    owner_id: int | None

    @property
    def storage_object(self) -> StorageObjectRef | None:
        """Return this node's physical object, or ``None`` when nothing was uploaded."""
        if not self.storage_key or not self.object_key:
            return None
        return StorageObjectRef(self.storage_key, self.object_key)

    def delete(
        self, using: str | None = None, keep_parents: bool = False
    ) -> tuple[int, dict[str, int]]:
        """Delete associated file while deleting node instance.

        The physical object is removed *before* the row: if the backend delete
        fails the row stays intact and retrying is safe (backend deletes ignore
        missing objects), while a failed row write afterwards cannot leave an
        unreferenced object on disk.
        """
        self.file.delete()
        result = super().delete(using=using, keep_parents=keep_parents)
        return result


class ActiveFsNodeManager(models.Manager):
    """Visible nodes only: not tombstoned, not in the trash, not retained scaffolding."""
    def get_queryset(self) -> models.QuerySet:
        return super().get_queryset().filter(
            deleted_at__isnull=True,
            trashed_at__isnull=True,
            trash_retained_at__isnull=True,
        )


class TrashFsNodeManager(models.Manager):
    """Trashed nodes that are still restorable (not purged, not retained scaffolding)."""
    def get_queryset(self) -> models.QuerySet:
        return super().get_queryset().filter(
            trashed_at__isnull=False,
            deleted_at__isnull=True,
            trash_retained_at__isnull=True,
        )


class FsNode(AbstractFsNode):
    """File or directory node."""
    id = models.UUIDField(primary_key=True, db_index=True, default=uuid.uuid4, blank=True)
    # TODO: check if CompositeKey(uuid4+user_id) can be primary key

    class TypeChoices(models.TextChoices):
        DIRECTORY = "directory", "Directory"
        FILE = "file", "File"
        SYMLINK = "symlink", "Symlink"

    SYMLINK_MIME_TYPE = "inode/symlink"

    name = models.CharField(
        verbose_name="Name",
        max_length=255,
        db_index=True,
        blank=False, null=False,
    )
    size = models.PositiveBigIntegerField(
        verbose_name="Size",
        default=0,
        help_text="Size in bytes",
        editable=False,
    )

    type = models.CharField(
        verbose_name="Node type",
        max_length=16,
        db_index=True,
        choices=TypeChoices,
    )
    parent = models.ForeignKey(
        "self",
        related_name="children_set",
        # blank and null means parent is root directory
        blank=True,
        null=True,
        db_index=True,
        # Can not delete non-empty directory
        on_delete=models.PROTECT,
        # Can not create directory in file (not a database constraint, should be validated with `FsNode.clean_fields()`)
        limit_choices_to={"type": TypeChoices.DIRECTORY},
    )
    link_target = models.ForeignKey(
        "self",
        related_name="+",
        blank=True,
        null=True,
        on_delete=models.SET_NULL,
        limit_choices_to={"type": TypeChoices.DIRECTORY},
    )
    created_at = models.DateTimeField(
        verbose_name="Creation date",
        auto_now_add=True,
    )

    # deleted_at + FsNodeDeletionJob is a tombstone for background cleanup:
    # the final stage after permanent deletion or a trash purge.
    deleted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    deletion_job = models.ForeignKey(
        FsNodeDeletionJob,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="nodes",
        db_index=True,
    )

    # Trash (recycle bin) state. Trashed nodes stay attached to the tree but
    # are excluded from the `active` manager until restored or purged.
    trashed_at = models.DateTimeField(null=True, blank=True, db_index=True)
    trashed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        related_name="+",
        blank=True,
        null=True,
        on_delete=models.SET_NULL,
    )
    # UUID of the trash operation: nodes trashed together share one batch.
    # Restoring an entry restores exactly one batch, which keeps the restored
    # subtree free of internal name conflicts.
    trash_batch_id = models.UUIDField(null=True, blank=True, db_index=True)
    # Denormalized TTL: the node is purged after this timestamp.
    trash_purge_after = models.DateTimeField(null=True, blank=True, db_index=True)
    # Retained scaffolding: directories kept only as the path to trashed
    # descendants. Invisible both in the file manager and in the trash.
    trash_retained_at = models.DateTimeField(null=True, blank=True, db_index=True)

    objects = models.Manager()
    active = ActiveFsNodeManager()
    trash = TrashFsNodeManager()

    class Meta:
        verbose_name = "Node"
        verbose_name_plural = "Nodes"
        indexes = [
            # Path walking resolves each segment with
            # ``owner + parent + name``. Without this composite index SQLite
            # falls back to the low-selectivity ``owner_id`` index and scans
            # every node of the user for each path segment.
            models.Index(
                fields=["owner", "parent", "name"],
                name="fsnode_owner_parent_name_idx",
                condition=Q(
                    deleted_at__isnull=True,
                    trashed_at__isnull=True,
                    trash_retained_at__isnull=True,
                ),
            ),
        ]
        constraints = [
            # Unique constraint for non-root nodes: active nodes must have unique names
            #  within the same parent and storage. Tombstones, trashed and retained
            #  nodes may have duplicate names.
            models.UniqueConstraint(
                fields=["name", "parent", "storage_key"],
                condition=Q(
                    deleted_at__isnull=True,
                    trashed_at__isnull=True,
                    trash_retained_at__isnull=True,
                ),
                name="uniq_active_name_parent_storage",
            ),
            # Unique constraint for root nodes (parent is null):
            #  active root nodes must have unique names within the same storage.
            # Default SQL behavior (parent=NULL) allows to have duplicates.
            models.UniqueConstraint(
                fields=["name", "storage_key", "owner"],
                condition=Q(
                    parent__isnull=True,
                    deleted_at__isnull=True,
                    trashed_at__isnull=True,
                    trash_retained_at__isnull=True,
                ),
                name="uniq_active_root_name_storage",
            ),
        ]

    get_type_display: typing.Callable
    trashed_by_id: int | None
    parent_id: int | None

    def __str__(self) -> str:
        return f'{self.get_type_display()} "{self.name}"'

    @property
    def is_directory(self) -> bool:
        """Check if node is a directory or a navigable directory link."""
        return self.type in (self.TypeChoices.DIRECTORY, self.TypeChoices.SYMLINK)

    @property
    def is_file(self) -> bool:
        """Check if node is file."""
        return self.type == self.TypeChoices.FILE

    @property
    def is_symlink(self) -> bool:
        """Check if node is a link to a directory."""
        return self.type == self.TypeChoices.SYMLINK

    def clean(self) -> None:
        super().clean()

        if self.is_directory:
            self.file = None


class UserFsNodeFavorite(models.Model, StandardModelType["UserFsNodeFavorite"]):
    """A user's favourite file or directory."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="fs_node_favorites",
    )
    fs_node = models.ForeignKey(
        FsNode,
        on_delete=models.CASCADE,
        related_name="user_favorites",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = "Favorite"
        verbose_name_plural = "Favorites"
        ordering = ("-created_at",)
        constraints = [
            models.UniqueConstraint(
                fields=["user", "fs_node"],
                name="uniq_user_fs_node_favorite",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.user} → {self.fs_node}"


class FsNodeArchiveJob(BackgroundJob, StandardModelType["FsNodeArchiveJob"]):
    """Background job that builds a ZIP archive for a directory snapshot."""

    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        RUNNING = "running", "Running"
        READY = "ready", "Ready"
        FAILED = "failed", "Failed"
        EXPIRED = "expired", "Expired"
        CANCELLED = "cancelled", "Cancelled"

    ACTIVE_STATUSES = (Status.PENDING, Status.RUNNING, Status.READY)

    requested_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="archive_jobs",
    )
    fingerprint = models.CharField(max_length=64, db_index=True)
    status = models.CharField(
        max_length=16,
        choices=Status,
        default=Status.PENDING,
        db_index=True,
    )
    total_files = models.PositiveIntegerField(default=0)
    total_bytes = models.PositiveBigIntegerField(default=0)
    processed_files = models.PositiveIntegerField(default=0)
    processed_bytes = models.PositiveBigIntegerField(default=0)
    archive_key = models.CharField(max_length=255, blank=True)
    archive_size = models.PositiveBigIntegerField(default=0)
    archive_md5 = models.CharField(max_length=32, blank=True)
    cancel_requested = models.BooleanField(default=False)
    started_at = models.DateTimeField(null=True, blank=True)
    expires_at = models.DateTimeField(null=True, blank=True, db_index=True)
    last_accessed_at = models.DateTimeField(null=True, blank=True, db_index=True)
    reserved_bytes = models.PositiveBigIntegerField(default=0)

    class Meta:
        verbose_name = "Archive job"
        verbose_name_plural = "Archive jobs"
        constraints = [
            models.UniqueConstraint(
                fields=["root_node_uuid", "fingerprint"],
                condition=Q(status__in=("pending", "running", "ready")),
                name="uniq_active_archive_job",
            ),
        ]

    items: models.QuerySet["FsNodeArchiveItem"]

    def __str__(self) -> str:
        return f"ArchiveJob {self.pk} ({self.status})"


class FsNodeArchiveItem(models.Model, StandardModelType["FsNodeArchiveItem"]):
    """Immutable manifest entry: snapshot metadata and deletion protection for one node."""

    class EntryType(models.TextChoices):
        FILE = "file", "File"
        DIRECTORY = "directory", "Directory"

    job = models.ForeignKey(
        FsNodeArchiveJob,
        on_delete=models.CASCADE,
        related_name="items",
    )
    node = models.ForeignKey(
        FsNode,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="archive_items",
    )
    entry_type = models.CharField(max_length=16, choices=EntryType)
    zip_path = models.CharField(max_length=1024)
    # Snapshot of the physical source object: (storage_id, object_key) is copied
    # from FsNode.storage_id / FsNode.file at request time. It is not resolved
    # through the `node` FK at build time on purpose: `FsNode.file` is mutable
    # (re-upload, replace, storage migration) and PROTECT only prevents deletion.
    # An empty object_key marks a directory or a file node that was never uploaded.
    # The length matches FsNode.object_key: keys embed the node UUID (36 chars)
    # plus the file name, so 255 is not enough for long file names.
    object_key = models.CharField(max_length=1024, blank=True)
    storage_key = models.CharField(max_length=64, null=True, blank=True, db_index=True)
    file = model_fields.FileRefField(
        storage_key_field="storage_key",
        object_key_field="object_key",
        verbose_name="File",
        blank=True,
    )
    size = models.PositiveBigIntegerField(default=0)
    md5 = models.CharField(max_length=32, blank=True)
    modified_at = models.DateTimeField(null=True, blank=True)
    position = models.PositiveIntegerField()

    class Meta:
        verbose_name = "Archive item"
        verbose_name_plural = "Archive items"
        constraints = [
            models.UniqueConstraint(
                fields=["job", "node"],
                condition=Q(node__isnull=False),
                name="uniq_archive_item_node",
            ),
            models.UniqueConstraint(
                fields=["job", "zip_path"],
                name="uniq_archive_item_zip_path",
            ),
            models.UniqueConstraint(
                fields=["job", "position"],
                name="uniq_archive_item_position",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.zip_path} ({self.entry_type})"

    @property
    def storage_object(self) -> StorageObjectRef | None:
        """Return the snapshotted source object.

        ``None`` means the entry has no physical source: a directory or a file
        node that was created but never uploaded.
        """
        if not self.storage_key or not self.object_key:
            return None
        return StorageObjectRef(self.storage_key, self.object_key)


class NodeAccessGrant(models.Model, StandardModelType["NodeAccessGrant"]):
    """A personal access grant to a node, active only after recipient consent."""

    class ActiveManager(models.Manager):
        def get_queryset(self) -> models.QuerySet:
            return super().get_queryset().filter(
                state=NodeAccessGrant.State.ACCEPTED,
                revoked_at__isnull=True,
                node__deleted_at__isnull=True,
                node__trashed_at__isnull=True,
                node__trash_retained_at__isnull=True,
            )

    class Role(models.TextChoices):
        VIEWER = "viewer", "Viewer"
        EDITOR = "editor", "Editor"

    class State(models.TextChoices):
        PENDING = "pending", "Pending"
        ACCEPTED = "accepted", "Accepted"
        DECLINED = "declined", "Declined"
        LEFT = "left", "Left"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    node = models.ForeignKey(
        "storage.FsNode",
        on_delete=models.CASCADE,
        related_name="access_grants",
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="node_access_grants",
    )
    role = models.CharField(max_length=16, choices=Role)
    state = models.CharField(
        max_length=16,
        choices=State,
        default=State.PENDING,
        db_index=True,
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="created_node_access_grants",
    )
    link_node = models.OneToOneField(
        "storage.FsNode",
        on_delete=models.SET_NULL,
        related_name="+",
        null=True,
        blank=True,
    )
    revoked_at = models.DateTimeField(null=True, blank=True)
    # When the current offer was created. Re-offering a declined/left/revoked
    # grant refreshes it, so both the offer TTL and the daily ceiling use this
    # timestamp as "the last time we sent an offer".
    created_at = models.DateTimeField(default=now)
    updated_at = models.DateTimeField(auto_now=True)

    objects = models.Manager()
    active = ActiveManager()

    class Meta:
        verbose_name = "Node access grant"
        verbose_name_plural = "Node access grants"
        indexes = [
            models.Index(fields=("user", "node"), name="node_grant_user_node_idx"),
            models.Index(fields=("user", "state"), name="node_grant_user_state_idx"),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=["node", "user"],
                name="uniq_node_access_grant_user",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.node} → {self.user}: {self.role} ({self.state})"

    @property
    def is_active(self) -> bool:
        """Mirror request-time active status for display/API code."""
        return self.state == self.State.ACCEPTED and self.revoked_at is None


class TempUpload(models.Model, StandardModelType['TempUpload']):
    """Public link for upload."""

    class Status(models.IntegerChoices):
        UPLOADING = 1, _("Uploading")
        COMPLETE = 2, _("Complete")
        FAILED = 3, _("Failed")
        CANCELED = 4, _("Canceled")
        PROCESSING = 5, _("Processing")

    token = models.UUIDField(max_length=32, unique=True, editable=False, default=uuid.uuid4)

    fs_node = models.OneToOneField(
        FsNode,
        limit_choices_to={
            'type': FsNode.TypeChoices.FILE,
        },
        on_delete=models.CASCADE,
    )

    status = models.PositiveSmallIntegerField(choices=Status, default=Status.UPLOADING)
    created_at = models.DateTimeField(auto_now_add=True)
    completed_on = models.DateTimeField(null=True, blank=True)

    def mark_complete(self) -> None:
        """Mart as complete."""
        self.status = self.Status.COMPLETE
        self.completed_on = now()
        self.save(update_fields=('status', 'completed_on'))
