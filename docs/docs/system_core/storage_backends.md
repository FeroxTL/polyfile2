# Storage backends

## Why storage backends?

Polyfile is designed to be storage-agnostic. The same logical file tree ([FsNode](models_data_model.md)) can live on different physical storage systems without changing how users interact with files. Storage backends decouple:

- **Logical structure** (directories/files represented as [FsNode](models_data_model.md)) from
- **Physical storage** (where bytes actually go)

Backends are not entities in the database. They are configured once, in `settings.STORAGE_BACKENDS`, and every node references one of them by key (`FsNode.storage_key`).

## How they work

### Abstraction layer

All backends inherit from `StorageBackend` in `polyfile.contrib.backends.base`. The interface is intentionally small:

- `open(name, mode="rb")` - open an existing object for reading
- `save(name, content)` - save a file-like object under `name`
- `delete(name)` - remove an object (missing objects are ignored)
- `exists(name)` - check whether an object exists
- `size(name)` - return object size in bytes
- `delete_many(names)` - bulk delete objects efficiently (default implementation loops over `delete`)
- `download_url(instance)` - generate a URL to download a file through Polyfile's controlled download flow

Backends are resolved by `FsStorageHandler` (`polyfile.apps.storage.handler.fs_storages`): `fs_storages[key]` builds the configured backend lazily and caches it per key. Definitions are re-read from settings on every lookup, so overriding the setting takes effect immediately.

### Configuration

Each entry of `STORAGE_BACKENDS` is a dict in Django's shape:

```python
{
    "local": {
        "BACKEND": "polyfile.contrib.backends.file_system_backend.backend.FileSystemBackend",
        "OPTIONS": {"location": "/mnt/storage", "upload_to": "%Y/%m/%d/"},
    },
}
```

- `BACKEND` - dotted Python path of a `StorageBackend` subclass. There is no `name` column and no registration list: the path itself is the identity.
- `OPTIONS` - flat dict handed to the backend constructor; values stay strings.

The out-of-the-box default (clean install) points at one key, `"local"`, backed by `FileSystemBackend` rooted at `DATA_DIR/storage` with `upload_to="%Y/%m/%d/"`. New users and new nodes get that key (`User.storage_key` defaults to the first configured key).

### Overriding from `.env`

Any `STORAGE_BACKENDS__*` variable switches the whole dict to environment-driven configuration; otherwise the default in `settings.py` is used. One line per value:

```bash
STORAGE_BACKENDS__local__BACKEND=polyfile.contrib.backends.file_system_backend.backend.FileSystemBackend
STORAGE_BACKENDS__local__OPTIONS__location=/mnt/storage
STORAGE_BACKENDS__local__OPTIONS__upload_to=%Y/%m/%d/
```

- `STORAGE_BACKENDS__<key>__BACKEND` and `STORAGE_BACKENDS__<key>__OPTIONS__<option>` are the only accepted forms. Setting bare `STORAGE_BACKENDS=...` is rejected (a dict cannot be set from the environment).
- Segment case is ignored: storage keys, field names and option names are normalized to lowercase (Windows reports every variable name uppercased), values keep their text.
- Each key must define a `BACKEND`; an entry without one fails at startup with `ImproperlyConfigured`.

The parser lives in `polyfile.core.utils.read_storage_backends()`; the `.env` value rules are documented in [environment variables](../operations/environment_variables.md).

### Storage is fixed per node, not per user

`FsNode.storage_key` is chosen **once, when the node is created**: `create_fs_node` calls `resolve_storage_key(owner)` (`polyfile/apps/storage/handler.py`) and stamps the result onto the new row. That function is the single seam for placement — a future size- or tier-based policy would change it instead of every creation call site. It raises when the owner has no configured key, so uploads fail early with an actionable error rather than writing bytes nowhere.

What each operation does to bytes and storage:

| Operation            | Effect                                                                                                               |
|----------------------|----------------------------------------------------------------------------------------------------------------------|
| Rename               | none: `object_key` and `storage_key` stay the same                                                                   |
| Move (reparent)      | none: the row keeps its `object_key` and `storage_key`, even when the destination directory lives on another backend |
| Copy                 | new objects are written to the **destination owner's current** storage (`copy_service`)                              |
| Cross-owner transfer | rows change `owner` only; bytes and `storage_key` stay where they were                                               |

A move is therefore a metadata operation and never copies data; copy is the only operation that writes bytes to another backend.

Consequences worth remembering:

- changing `User.storage_key` affects only files created afterwards — existing files keep their old key, and there is no automatic migration (see the feature matrix);
- a subtree received from another user physically stays on the sender's backend;
- storage keys are identities: removing or renaming a key in `.env` orphans the rows and objects that point at it. Never delete a configured key while data still exists on it — drain or move those nodes first.

### Node-local data: previews and archives

Previews and built archives (`ARCHIVE_ROOT`) are derived data: previews are regenerated on demand, archives are rebuilt by the archive worker. Preview files are written through a `PreviewBackend` (`polyfile/apps/storage/preview_backends/`): `LocalPreviewBackend` stores `<variant>/<content_key>.webp` under `POLYFILE_PREVIEW_DIR` (default `local`), `S3PreviewBackend` stores `<prefix><variant>/<content_key>.webp` in an S3-compatible bucket (optional `polyfile[s3]` extra; `POLYFILE_PREVIEW_S3_REDIRECT=true` serves presigned URLs, otherwise bytes stream through Django), and `POLYFILE_PREVIEW_BACKEND` may also point to a custom `PreviewBackend` subclass by dotted path. A `PreviewEntry` row per object (content key, variant, size, `last_accessed_at`, backend) drives `purge_expired_previews` across backends; cache hits update `last_accessed_at` (throttled), and the local backend additionally cleans unindexed stray files (`*.part`, `*.lock`, legacy files without index rows). With the S3 backend, leftovers from crashed generations are not swept by code — rely on `PreviewEntry` TTL/LRU purge and an optional bucket Lifecycle rule.

On a single application node this is invisible. With several app nodes:

- **previews** — with the `local` backend every node generates and caches its own copy (duplicates CPU; use the `s3` backend for a shared cache). Single-flight uses a DB lease (`PreviewGenerationLease`), so it works across hosts; host-local `.slots` still cap concurrent generations per node. Do not point `POLYFILE_PREVIEW_DIR` at a shared network mount for the local backend: atomic `os.replace` varies on NFS/SMB.
- **archives** — a ZIP built by the worker on node A is not reachable through node B: the download answers `404`. Supported only while `ARCHIVE_ROOT` is on storage shared by all app nodes, or once archives are delivered from S3 (see the feature matrix).

## File system backend

The reference implementation is `FileSystemBackend` in `polyfile.contrib.backends.file_system_backend.backend`.

### Configuration

Configured via `OPTIONS`. At minimum, it requires `location` (the base directory on disk where files will be stored). It also supports `upload_to` for generating subdirectories (by default uses `now().strftime(self.upload_to)`, creating date-based organization).

There is no prefix option: the root of a backend is dedicated to this Polyfile instance entirely. If you need isolation, point separate installations at different roots.

### Upload flow

File uploads in Polyfile use a two-step flow tied to [TempUpload](models_data_model.md#tempupload):

1. **Initiate** - Client calls the API to create a file [FsNode](models_data_model.md#fsnode). A `TempUpload` is created with a token and the API returns an `upload_url`. For a replacement (`replace: true` on touch), the existing node is reused and its `TempUpload` is refreshed with a new token.

2. **Upload** - Client sends raw file bytes to that upload URL (see [API reference](../operations/api_reference.md)).

3. **Store** - `upload_service.save_upload()` reads the request body into a spooled temporary file, computes MD5 and MIME type, then calls `backend.save()` to publish the object atomically (via a temporary `.part` file and `os.replace`). It updates the `FsNode` with `size`, `md5`, and `mime_type`.

4. **Replace** - When the node already has content, the new object is written to a fresh key (the base key plus a random suffix). Only after that write succeeds does the node point at the new object and the previous key go into `PendingObjectDeletion`. The [deletion worker](recursive_deletion_background_jobs.md) removes queued objects in batches. A failed replacement therefore leaves the old file untouched, and the node's UUID, metadata and share links stay valid.

### Deletion

`FileSystemBackend.delete_many()` unlinks files directly with `os.unlink()`. It treats `FileNotFoundError` as success (idempotent) and collects other `OSError` instances as failures in the results dict.

The [deletion worker](recursive_deletion_background_jobs.md) groups its outbox rows by `storage_key` and refuses to drain a key whose backend is no longer configured, so misconfigured storage shows up as an explicit failure instead of silent data loss.

### Download

`download_url()` generates a URL that routes through Polyfile's controlled download mechanism (`reverse('download_file', ...)`), keeping download logic centralized rather than exposing raw filesystem paths directly.

## Path handling

Path manipulation in backends and storage logic should use `pathlib.PurePosixPath` to ensure consistent forward-slash separators regardless of the host OS. This is important for cross-platform compatibility ([Security/constraints](security.md)).

## Extending with new backends

To add support for a new storage (e.g., S3):

1. **Create backend class** - Inherit from `StorageBackend`. Implement `open()`, `save()`, `delete()`, `exists()`, `size()`, `download_url()`, and override `delete_many()` if bulk operations are more efficient for that backend.
2. **Configure it** - point a key's `BACKEND` at your class with the options the constructor needs:

   ```bash
   STORAGE_BACKENDS__s3__BACKEND=polyfile.contrib.backends.s3_backend.backend.S3Backend
   STORAGE_BACKENDS__s3__OPTIONS__bucket=my-bucket
   STORAGE_BACKENDS__s3__OPTIONS__region=eu-central-1
   ```
3. **Test** - exercise the upload/download flow, a copy across two keys, and a full subtree deletion against it.

## Related docs

- [Models & data model](models_data_model.md) - FsNode, TempUpload
- [Recursive deletion/background jobs](recursive_deletion_background_jobs.md) - how physical deletion is coordinated
- [API reference](../operations/api_reference.md) - upload/download endpoints
- [Environment variables](../operations/environment_variables.md) - `STORAGE_BACKENDS__*` rules
- [Security](security.md) - path/filename constraints and validation
