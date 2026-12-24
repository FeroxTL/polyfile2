# API reference

## Overview

The main file management APIs live in `polyfile/apps/storage/api.py`. Read operations are path- or UUID-based; all mutations (create, rename, delete, share) address nodes by their UUID (`FsNode.id`). All file operations go through the storage/tree logic and respect [security constraints](../system_core/security.md).

## Storage API

Base paths are wired in `polyfile/core/urls.py` and `polyfile/apps/storage/urls.py`. Most endpoints are under `/api/v1/fs-node/`.

### List/get nodes
`GET /api/v1/fs-node/` or `GET /api/v1/fs-node/<uuid:node_id>/`

**Query params (both forms):**
- `path` (optional, defaults to `/`, path-based form only) - Logical path to the node
- `limit` (optional, default `200`, max `1000`) - Number of children per page
- `sort` (optional, default `name`) - `name`, `size`, `created_at` or `modified_at`
- `order` (optional, default `asc`) - `asc` or `desc`
- `cursor` (optional) - Opaque cursor returned as `next_cursor` by the previous page

**Behavior:**
Returns the current node, its ancestors (breadcrumb chain, root first) and one page of its children. UUID lookups are owner-scoped: a foreign, deleted or unknown UUID returns 404. For the virtual root (`path=/` or no `node_id`), `current.id` is `null` and `ancestors` is empty.

Children are ordered server-side: directories always come first, then the selected `sort` field in the requested `order`, with deterministic tiebreakers (case-insensitive name, name, id). Pages are keyset-based: pass `next_cursor` back as `cursor` to fetch the next page; `next_cursor` is `null` on the last page. Cursors are bound to the user, the listed directory and the `sort`/`order` pair; a stale, foreign or malformed cursor returns `400`.

**Response format:**
```json
{
  "current": {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "parent_id": "6a2e8400-e29b-41d4-a716-446655440001",
    "name": "example.txt",
    "type": "file",
    "created_at": "2026-01-01T00:00:00Z",
    "modified_at": "2026-01-01T00:00:00Z",
    "size": 1024,
    "mime_type": "text/plain",
    "md5": "d41d8cd98f00b204e9800998ecf8427e",
    "file": "user/123/example.txt",
    "download_url": "/download/550e8400-e29b-41d4-a716-446655440000/",
    "path": "/folder/example.txt"
  },
  "ancestors": [
    {"id": "6a2e8400-e29b-41d4-a716-446655440001", "name": "folder"}
  ],
  "children": [
    {
      "id": "11111111-1111-1111-1111-111111111111",
      "parent_id": "550e8400-e29b-41d4-a716-446655440000",
      "name": "subfolder",
      "type": "directory"
    }
  ],
  "next_cursor": null
}
```

### Create directory
`POST /api/v1/fs-node/mkdir`

**JSON body:**
- `name` (required) - Directory name (reserved characters `< > : " / \ | ? *` are rejected)
- `parent_id` (optional, default `null`) - UUID of the parent directory; `null` creates in the virtual root

**Requirements:** User must have `storage_id` configured.

**Behavior:** Creates a directory [FsNode](../system_core/models_data_model.md#fsnode) in the tree. A foreign or missing `parent_id` returns 404; a file parent returns 409; a duplicate name returns 409.

### Initiate file upload
`POST /api/v1/fs-node/touch`

**JSON body:**
- `name` (required) - File name
- `parent_id` (optional, default `null`) - UUID of the parent directory
- `replace` (optional, default `false`) - Reuse an existing file with the same name
  instead of returning `409`

**Requirements:** User must have `storage_id` configured.

**Behavior:** Creates a file [FsNode](../system_core/models_data_model.md#fsnode) and a
[TempUpload](../system_core/models_data_model.md#tempupload) token. Returns node data plus
`upload_url` for uploading raw content. Every call issues a fresh `TempUpload` token in the
`uploading` state, including when an existing file is replaced.

With `replace: true` an existing file with the same name is reused: its `id`, `parent_id`,
`share` and other node metadata are preserved, and the upload writes new content. Directories
can never be replaced. If the name belongs to a directory, the request still returns `409`.

**Response (example):**
```json
{
  "id": "11111111-1111-1111-1111-111111111111",
  "parent_id": "6a2e8400-e29b-41d4-a716-446655440001",
  "name": "report.pdf",
  "upload_url": "/upload/<token>/"
}
```

**Conflict response:** When the name is taken and `replace` is not set, the error carries
the existing node so a client can offer replacement:

```json
{
  "error_id": "FsNodeExistsError",
  "description": "Target object already exists.",
  "detail": "File named \"report.pdf\" already exists",
  "existing_node_id": "6a2e8400-e29b-41d4-a716-446655440001",
  "existing_type": "file"
}
```

`existing_type` is `file` or `directory`; only files can be replaced.

See [Storage backends](../system_core/storage_backends.md#upload-flow) for upload details.

### Update node (rename or move)
`PATCH /api/v1/fs-node/<uuid:node_id>/`

**JSON body:** send exactly one of:
- `name` - New file or directory name (rename; reserved characters `< > : " / \ | ? *` are rejected, 255 characters max)
- `parent_id` - Destination directory UUID, or `null` to move the node to the virtual root (move)

An empty body, or a body containing both fields, returns `400 FieldValidationError`.

**Rename behavior:** Renames the node in place. The node keeps its UUID, parent, type, stored object and public share links; only the leaf name changes. Renaming to the current name is a no-op. Foreign, deleted and trashed UUIDs return 404.

**Move behavior:** Reparents the node without copying it. The UUID, leaf name, type, stored object key, public shares, the whole subtree and `modified_at` stay unchanged. Moving to the current parent is a no-op. The destination must be an active directory owned by the user; otherwise:

- unknown, foreign, deleted or trashed destination UUIDs → `404 FsNodeNotFoundError`
- a file destination → `409 NotADirectoryError`
- moving a node into itself or into its own subtree → `400 FsNodeMoveError`
- an active sibling with the node's name already exists in the destination → `409 FsNodeExistsError` (no automatic rename)

A user's data may live across several storage backends, so moves never check storage: the row keeps its own object key and backend when it is reparented.

**Response (example):**
```json
{
  "id": "11111111-1111-1111-1111-111111111111",
  "parent_id": "6a2e8400-e29b-41d4-a716-446655440001",
  "name": "renamed-report.pdf",
  "type": "file"
}
```

**Conflict response:** A sibling with the new name already active returns `409 FsNodeExistsError` with the same `existing_node_id` / `existing_type` fields as the upload conflict:

```json
{
  "error_id": "FsNodeExistsError",
  "description": "Target object already exists.",
  "detail": "File named \"report.pdf\" already exists",
  "existing_node_id": "6a2e8400-e29b-41d4-a716-446655440001",
  "existing_type": "file"
}
```

### Delete node
`DELETE /api/v1/fs-node/<uuid:node_id>/`

**Behavior:** By default the node (and its subtree) is **moved to the Trash**: it disappears from the file manager, appears in `/trash`, and stays restorable for `POLYFILE_TRASH_TTL_DAYS` (default 30). The operation is synchronous and returns `200` with the trashed entry. Foreign, deleted or unknown UUIDs return 404.

Add `?permanent=true` to delete immediately: the node's subtree is marked for deletion and a [FsNodeDeletionJob](../system_core/models_data_model.md#fsnodedeletionjob) is created; the response is `202 Accepted` (asynchronous deletion). Nodes already in the Trash are not touched — their ancestor directories become retained scaffolding, see [Trash](#trash).

**Response (trash):**
```json
{
  "id": "<uuid>",
  "name": "report.pdf",
  "type": "file",
  "trashed_at": "2026-01-01T12:00:00Z",
  "trash_purge_after": "2026-01-31T12:00:00Z"
}
```

**Response (`?permanent=true`):**
```json
{
  "job_id": "<uuid>",
  "status": "pending"
}
```

Details in [Recursive deletion/background jobs](../system_core/recursive_deletion_background_jobs.md).

### Trash
`GET /api/v1/trash/`

**Behavior:** Lists the objects the user deleted, newest first. Only trash entry roots are returned: the contents of a deleted directory are not listed. Each item carries only `id`, `name`, `type`, `trashed_at` and `trash_purge_after`.

**Response:**
```json
{
  "entries": [
    {"id": "...", "name": "report.pdf", "type": "file", "trashed_at": "...", "trash_purge_after": "..."}
  ]
}
```

`POST /api/v1/trash/<uuid:entry_id>/restore`

**Behavior:** Restores an entry to its original path. The path is read from the database, so a renamed ancestor is respected. If an active ancestor directory with the same name appeared meanwhile, the retained directory is merged into it; if the sibling is a file, the restored directory is renamed `name (N)`. Trashed ancestors are restored implicitly (chain restore).

**Body:** `{"on_conflict": "fail" | "rename"}` (default `fail`). `fail` answers `409` with `existing_node_id`/`existing_type` when a same-name active sibling exists; `rename` restores as `name (N)`.

**Response:**
```json
{
  "node": {"id": "...", "name": "...", "...": "..."},
  "restored_entries": [{"id": "...", "name": "parent-dir", "type": "directory"}],
  "notices": [{"type": "merged", "name": "docs"}]
}
```

`DELETE /api/v1/trash/<uuid:entry_id>/`

**Behavior:** Permanently deletes the entry's own batch. Nested trash entries **survive and stay visible**; their ancestor directories (including the deleted entry root) become invisible retained scaffolding until those entries are restored or purged. Returns `202` with a job id.

`POST /api/v1/trash/empty`

**Behavior:** Permanently deletes every visible trash entry of the user (one job per entry). Returns `202` with `job_ids`. Nested entries are protected by the same rule as above.

### Storage management

`GET /api/v1/storage-usage/`

**Behavior:** Lists the authenticated user's own file nodes that still take up space — active, trashed and awaiting permanent deletion. Directories, symlinks and foreign trees are never included. One request returns both the listing page and the space aggregates; `by_type` and `by_state` each sum to `total`. Cursor pagination (`limit` 200–1000) and the same `sort`/`order` options as node listings, plus an optional `group=<key>` filter that narrows rows to one MIME group (the UI's "By type" segments; `other` is the residual bucket). The aggregates are never filtered — they always describe the whole tree. The `state` of an item is `active`, `trash` (trashed, waiting for the retention TTL) or `pending_purge` (committed to permanent deletion by a deletion job). Each item also carries a `can_purge` boolean: `true` when a single permanent-delete request can remove it — active files via `DELETE /api/v1/fs-node/<id>?permanent=true`, trash-root entries via `DELETE /api/v1/trash/<id>/`. It is `false` for files nested inside a trashed folder (they are purged together with their entry) and for `pending_purge` rows (already queued for the deletion worker).

**Response:**
```json
{
  "total": {"bytes": 0, "files": 0},
  "by_type": [{"group": "images", "label": "Images", "bytes": 0, "files": 0}],
  "by_state": [{"state": "active", "label": "Active", "bytes": 0, "files": 0}],
  "results": [
    {"id": "...", "name": "report.pdf", "type": "file", "size": 1234, "mime_type": "application/pdf",
     "created_at": "...", "modified_at": "...", "state": "active", "can_purge": true, "download_url": "/media/..."}
  ],
  "next_cursor": null
}
```

Served by the `/storage` dashboard page (sidebar entry "Storage management").

### Deletion job status
`GET /api/v1/fs-node/deletion-jobs/<uuid:job_id>/`

**Behavior:** Returns status and progress for a deletion job owned by the authenticated user.

**Response:**
```json
{
  "job_id": "...",
  "status": "pending|running|done|failed|timeout|cancelled",
  "total_nodes": 0,
  "processed_nodes": 0,
  "last_error": "...",
  "created_at": "...",
  "finished_at": "..."
}
```

## Share API

- `POST /api/shares/` with JSON body `{"node_id": "<uuid>", "expires_at": "<iso datetime>|null"}` - create or reactivate a public share for the node (owner-scoped; foreign or unknown nodes return 404).
- `GET /api/shares/` - list the current user's shares (`status`, `page` query params).
- `POST /api/shares/<uuid:share_token>/revoke` - revoke a share (soft delete).
- `DELETE /api/shares/<uuid:share_token>/delete` - permanently delete a share.
- `GET /api/shares/detail/<uuid:share_token>/<path>/` - public read inside a share; `ancestors` never climb above the share root and the share root's `parent_id` is hidden. Accepts the same `limit`/`sort`/`order`/`cursor` params as `GET /api/v1/fs-node/`, returns `next_cursor`, and uses the same directory-first ordering. Cursors are scoped to the share token and the listed directory, so a cursor from another share returns `400`.

See [Sharing & signed tokens](../system_core/sharing_signed_tokens.md) for the full model.

## Upload & download

- **Upload**: `POST /upload/<token>/` - Upload raw file content using token from
  [TempUpload](../system_core/models_data_model.md#tempupload) (handled by storage views).
  The node may already have content when a file is being replaced; the new bytes are stored
  under a fresh object key and the old object is queued for deletion.

- **Download**: `GET /download/<uuid:pk>/` - Download file via controlled view using backend's [download_url()](../system_core/storage_backends.md#abstraction-layer)

### Directory archives

Directories are always downloaded asynchronously:

- `GET /download/<uuid:pk>/` - browser request; responds with `303 See Other` to the waiting page.
- `GET /download/<uuid:pk>/?format=json` - API request; responds with `202 Accepted`, a job id and `Retry-After`.
- `GET /download/jobs/<job_id>/` - HTML waiting page with polling.
- `GET /download/jobs/<job_id>/status/` - JSON job state, progress and `file_url` when ready.
- `GET /download/jobs/<job_id>/file/` - the ready ZIP archive (`202` while building, `410` when unavailable).
- `HEAD /download/jobs/<job_id>/file/` - availability preflight without streaming the ZIP; returns the same `200`/`202`/`410` status codes.

The `download_url` field in the file list points to the first endpoint for both files and directories.
The SPA uses `?format=json` and polls the status URL from the waiting modal. Before navigating to
`file_url`, it sends a `HEAD` request so a deleted or expired archive is reported inside the modal
instead of opening the JSON error response as a new page.

## Other endpoints
- `GET /api/v1/quota/` - The caller's quota. Returns `source` (which policy won:
  `override:<name>`, `group:<name>` or `default:<name>`) and a `limits` array with
  per-dimension `used`/`limit`/`remaining`/`percent` (`null` = unlimited). The payload
  also carries `pending_bytes`/`pending_files`: byte total and file count of tombstoned
  rows that still wait for physical deletion by the worker (files only, `0` when nothing
  is pending); the quota modal shows them as a "waiting for permanent deletion" line. Quotas are
  opt-in: when `POLYFILE_QUOTA_ENABLED=False` the response is
  `{"enabled": false, "source": null, "limits": []}`. Quota rejections return
  `507 QuotaExceeded`, `413 FileTooLarge` or `429 TooManyConcurrentUploads` with flat
  `dimension`/`limit`/`used`/`requested`/`remaining` fields in the body.
- `GET /api/dashboard-context/` - Dashboard context
- `POST /api/v1/user/logout/` - Logout ([Authentication & accounts](../system_core/authentication_accounts.md))

## Error handling
Uses custom exceptions from `polyfile.core.exceptions`:
- `FieldValidationError` for validation failures
- `BadRequest` for malformed JSON bodies
- `NotFound` for missing resources
- `InvalidUserStorageError` when user has no storage configured

Errors share a common JSON shape. Exceptions may add extra fields, which are merged into
the response body:

```json
{
  "error_id": "FsNodeExistsError",
  "description": "Target object already exists.",
  "detail": "File named \"report.pdf\" already exists",
  "existing_node_id": "...",
  "existing_type": "file"
}
```

All errors should follow [Security](../system_core/security.md) practices (clear messages, no leaking sensitive info).

## Related docs
- [Models & data model](../system_core/models_data_model.md)
- [Storage backends](../system_core/storage_backends.md)
- [Security](../system_core/security.md)
- [Recursive deletion/background jobs](../system_core/recursive_deletion_background_jobs.md)
- [Sharing & signed tokens](../system_core/sharing_signed_tokens.md)
