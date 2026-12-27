"""Generic upload logic for user files.

This service is storage-backend agnostic: it resolves the backend from
``FsNode.storage_key``, builds a safe object key, streams the request body,
computes metadata and publishes the file.
"""

import hashlib
import tempfile
import uuid
from datetime import datetime
from pathlib import PurePosixPath
from typing import BinaryIO

from django.core.files.utils import validate_file_name
from django.db import transaction
from django.http import HttpRequest

from polyfile.apps.quota import services as quota_services
from polyfile.apps.storage.handler import fs_storages
from polyfile.apps.storage.models import FsNode, PendingObjectDeletion
from polyfile.apps.storage.utils import get_mime_type

CHUNK_SIZE = 64 * 1024


def _build_object_key(fs_node: FsNode, suffix: str | None = None) -> str:
    """Build a safe, collision-free object key for the node's physical object.

    The key embeds the FsNode UUID (the node is always created before the
    upload starts) so that:
    - files with the same name uploaded on the same day never collide, even
      in different directories;
    - deleting a file and re-uploading it creates a new physical object, so a
      pending deletion of the old object can never remove the new one (the
      deletion worker deletes by object key);
    - renaming the node keeps the key valid, because the UUID never changes.

    A suffix is always present (see ``save_upload``): every write gets its own
    key, so a racing or replayed upload never overwrites an object that is
    still in flight. On replacements this also keeps the old object intact if
    the upload fails — the old key is then queued for deletion only after the
    new content is safely stored.
    """
    backend = fs_storages[fs_node.storage_key]
    upload_to = getattr(backend, "upload_to", "")
    dirname = datetime.now().strftime(upload_to) if upload_to else ""
    stem = "-".join(map(str, filter(None, (fs_node.pk, suffix, fs_node.name,))))
    filename = PurePosixPath(dirname) / stem
    return str(validate_file_name(str(filename), allow_relative_path=True))


def _compute_metadata(fileobj: BinaryIO) -> tuple[int, str, str]:
    """Return (size, md5_hex, mime_type) for a seekable file object."""
    fileobj.seek(0)
    digest = hashlib.md5()
    size = 0
    while chunk := fileobj.read(CHUNK_SIZE):
        digest.update(chunk)
        size += len(chunk)
    md5 = digest.hexdigest()
    fileobj.seek(0)
    mime_type = get_mime_type(fileobj)
    return size, md5, mime_type


def save_upload(fs_node: FsNode, request: HttpRequest) -> None:
    """Save a raw request body as the file content of ``fs_node``.

    A replacement writes to a new object key first. The previous object is
    queued for asynchronous deletion only after the node points to the new
    content, so a failed upload leaves the old file untouched. If the metadata
    cannot be persisted afterwards, the written object is deleted best-effort
    instead of being left unreferenced on disk.

    Quota enforcement (``polyfile.apps.quota``): the body is streamed to a
    temporary file and the actually received bytes are counted вЂ” ``Content-Length``
    is never trusted. A body larger than ``max_file_size`` aborts mid-stream,
    and the byte growth of the node is applied atomically before publishing so
    concurrent uploads cannot overshoot ``max_bytes``. A replacement that does
    not grow the file (``delta <= 0``) is always allowed, letting an over-limit
    user shrink their usage.
    """
    owner = fs_node.owner
    old_size = fs_node.size or 0
    backend = fs_storages[fs_node.storage_key]
    old_object_key = fs_node.object_key
    # Every write gets a unique key (not only replacements): a racing or
    # replayed upload must not overwrite an object that is still in flight.
    suffix = uuid.uuid4().hex[:12]
    object_key = _build_object_key(fs_node, suffix=suffix)

    # Stream into a spooled temporary file so we can compute metadata before
    # publishing the object. Small files stay in memory; large ones spill to disk.
    with tempfile.SpooledTemporaryFile(max_size=1024 * 1024, mode="w+b") as tmp:
        written = 0
        while chunk := request.read(CHUNK_SIZE):
            tmp.write(chunk)
            written += len(chunk)
            # Early abort: stop consuming the body as soon as the per-file
            # limit is exceeded. ``check_file_size`` is a no-op without quotas.
            quota_services.check_file_size(owner, written)
        size, md5, mime_type = _compute_metadata(tmp)

        # Apply the byte growth atomically before publishing. On failure the
        # node keeps its old content and the counters are untouched.
        growth = size - old_size
        if growth > 0:
            quota_services.consume_bytes(owner, growth)
        try:
            tmp.seek(0)
            backend.save(object_key, tmp)
        except Exception:
            if growth > 0:
                quota_services.release_bytes(owner, growth)
            raise

    # Metadata and the outbox entry for the replaced object are persisted as a
    # single unit: if either fails the node keeps pointing at its previous key,
    # which is the correct state for the object that was just superseded.
    try:
        with transaction.atomic():
            fs_node.object_key = object_key
            fs_node.size = size
            fs_node.md5 = md5
            fs_node.mime_type = mime_type
            # ``modified_at`` is auto_now: it must be listed here explicitly, or
            # _save_table skips the column and the timestamp stays stale. A stale
            # timestamp makes serve_file answer 304 and clients keep old bytes.
            fs_node.save(update_fields=("object_key", "size", "md5", "mime_type", "modified_at"))

            # A successful replacement that shrinks the file returns the freed
            # bytes, so an over-limit user can free space by uploading a smaller
            # version.
            if growth < 0:
                quota_services.release_bytes(owner, -growth)

            if old_object_key and old_object_key != object_key:
                PendingObjectDeletion.objects.get_or_create(
                    storage_key=fs_node.storage_key,
                    object_key=old_object_key,
                    defaults={"node_uuid": fs_node.pk},
                )
    except Exception:
        # Metadata failed after the charge was already applied outside the
        # transaction (the except above only covers storage-save failures).
        if growth > 0:
            quota_services.release_bytes(owner, growth)
        # The content reached the backend but the reference did not persist;
        # delete it best-effort so it never becomes an unreferenced orphan.
        # Backend deletes ignore missing objects, so this cannot mask anything.
        backend.delete(object_key)
        raise
