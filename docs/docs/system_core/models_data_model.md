# Models & data model

## Purpose of models

Polyfile's data model is built around representing a user file tree that can span different storage backends. The key idea is that files and directories are represented as entities in the database, while the actual file contents live in the configured [storage backends](storage_backends.md).

### Storage backends (configuration, not a model)
Backends are no longer rows in the database. They live in the `STORAGE_BACKENDS` setting (see [Storage backends](storage_backends.md)); each entry is a backend class plus options keyed by a storage key string. Overriding from `.env` replaces the whole configuration.

### FsNode
`FsNode` is the central entity representing files, directories and shared-folder links (symlinks) in the logical tree. 

- **Directories are virtual**: creating a directory does not necessarily create physical directories on disk in all backends - the tree structure is maintained in the database via parent-child relationships.
- **Files live in backends**: the actual content of files is stored by the [storage backend](storage_backends.md) (e.g., [FileSystemBackend](storage_backends.md#file-system-backend)). `FsNode` keeps metadata (name, size, mime type, md5), the object key inside the backend (`object_key`) and the storage key that identifies the backend (`storage_key`).
- **Storage is per node**: different nodes can live on different backends. `storage_key` is stamped once at creation via `resolve_storage_key(owner)`; a rename or move keeps it, so bytes never move between backends.
- **Symlinks are navigation only**: `type="symlink"` nodes (`link_target` FK, mime `inode/symlink`) represent a folder shared with the user inside their own tree. They carry no content, have no database children, are never trashed or tombstoned and do not count towards the node quota. See [personal sharing](#nodeaccessgrant).

### Deletion model
When deleting nodes, especially directories with subtrees, the system uses a tombstone approach. Nodes are marked as deleted (`deleted_at`) and assigned to a [FsNodeDeletionJob](#fsnodedeletionjob). Physical removal from backends and final cleanup from the database is handled asynchronously by the deletion worker - see [Recursive deletion/background jobs](recursive_deletion_background_jobs.md) for full details.

### Trash
Before a node is tombstoned it usually goes through the Trash. `FsNode` carries five trash fields:

- `trashed_at` - when the node was moved to the trash;
- `trashed_by` - who moved it there: the owner themselves, or a recipient with an editor grant trashing an entry inside a foreign tree;
- `trash_batch_id` - the delete operation; a subtree deleted in one request shares one batch, and restoring an entry restores exactly that batch;
- `trash_purge_after` - the denormalized TTL (`POLYFILE_TRASH_TTL_DAYS`, default 30 days);
- `trash_retained_at` - the node is a directory kept only as the *path* to trashed descendants. Retained nodes are invisible both in the file manager and in the trash.

Three managers reflect the states: `FsNode.active` (visible nodes), `FsNode.trash` (restorable entries) and `FsNode.objects` (everything). The partial unique constraints require `deleted_at`, `trashed_at` and `trash_retained_at` to be `NULL`, so a trashed or retained node never blocks a same-name active sibling. Paths are never stored twice: because a trashed node stays attached to its parent, restoring it returns it to the exact path held in the tree. The trash list shows the user's own entries and entries the user trashed in foreign trees (`trashed_by`); restoring is allowed for both, while purging and emptying the trash are reserved for the tree owner.

### FsNodeDeletionJob
`FsNodeDeletionJob` tracks asynchronous deletion of a subtree. It maintains status (e.g., pending/running/done/failed/timeout/cancelled), progress counters, locking information for the worker, and error details. For detailed behavior, states, and the worker algorithm, refer to [Recursive deletion/background jobs](recursive_deletion_background_jobs.md).

### TempUpload
`TempUpload` is used to handle file uploads securely. When a client initiates creating a file via the API ([API reference](../operations/api_reference.md#initiate-file-upload)), a `TempUpload` token is created tied to the newly created `FsNode` (of type file). The client then uploads the raw file content to the upload endpoint using that token. Once upload completes successfully, the upload is marked complete. This decouples file creation in the tree from the actual file transfer.

A replacement (`replace: true` on touch) reuses the existing `FsNode` and refreshes its `TempUpload` with a new token and the `uploading` status, so the node keeps its UUID and share links. The previous content is queued for deletion only after the new object is stored.

### PendingObjectDeletion
`PendingObjectDeletion` is a durable outbox for physical objects whose database rows are already gone or no longer referenced. The [deletion worker](recursive_deletion_background_jobs.md) drains it in batches and records failures in `attempts` and `last_error` for retries. Entries are created when recursive deletion removes file nodes and when a replaced file switches to a fresh object key.

### PreviewEntry
`PreviewEntry` is the sidecar index of generated preview files (`content_key`, `variant`, `size`, `created_at`, `last_accessed_at`, `backend`, unique on `content_key` + `variant`). Previews are content-addressed, regenerable derived data stored through a `PreviewBackend`; `backend` is the built-in alias (`local`, `s3`) or the dotted class path of a custom backend, so cleanup can reach objects produced by another backend. The table is not a foreign-key link to `FsNode` because several nodes with identical content share one cached preview. `purge_expired_previews` uses `last_accessed_at` and `size` for TTL/LRU cleanup and removes the object through the backend named in the row.

### PreviewGenerationLease
`PreviewGenerationLease` is a cross-host single-flight lock for one preview (`content_key`, `variant`, unique on the pair) with an owner `token` (UUID) and `expires_at` (TTL 600 s). Acquiring creates the row or atomically takes over an expired one; releasing deletes only the matching token. The lock is an optimization: if the database is unavailable generation continues without it (host-local slots still apply), and duplicates are harmless because previews are content-addressed.

### NodeAccessGrant
`NodeAccessGrant` implements user-to-user sharing of directories (distinct from the public, token-based sharing in `apps/share`). The recipient of an accepted grant gets a navigation-only `FsNode` symlink ("alias") in their own tree; the grant remains the single source of authorization.

- `node` - the shared directory (owned by the sender); `user` - the recipient; `role` - `viewer` or `editor`; `created_by` - the sender.
- `state` - `pending` → `accepted` → `left | declined`; `revoked_at` marks an owner-side revocation (re-issuing returns the grant to `pending`). Grants never expire; pending offers age out via `POLYFILE_SHARING_OFFER_TTL_DAYS`.
- `link_node` - OneToOne to the recipient's alias symlink, created on accept (dedup `name (N)` at their root), deleted immediately on revoke/leave/block/target trash, and re-created on target restore. `manage.py materialize_access_grants` recreates missing aliases idempotently.
- Writes inside the shared folder (mkdir/touch/upload/rename/move/trash) are resolved through the alias to the target owner's tree: quota and storage follow the **folder owner**; moves across the boundary change the subtree owner without moving bytes (`transfer_subtree`).

## Tree structure, paths and ancestors

Polyfile stores the tree as an adjacency list (`FsNode.parent` pointing to another `FsNode`, or `null` for roots). Node identity is the UUID primary key; paths are derived, never stored.

- **UUID identity**: every mutation (create/delete/share) addresses nodes by `FsNode.id` and is owner-scoped. Path segments are resolved by indexed `(owner, parent, name)` lookups (`get_fs_node_by_path_name`), one query per level.
- **Ancestor chain**: `get_fs_node_ancestors()` uses a small [django-cte](https://github.com/dimagi/django-cte) recursive CTE that walks *up* from a node to its root (O(depth)). For public shares it is clipped at the share root (`stop_at`), so ancestors never leak above the shared subtree.
- **Derived path**: a node's full logical path is built in Python from the ancestor chain (`build_fs_node_path`) when a response needs it. There is no `FsNode.path` property anymore.
- **API responses** carry `id`, `parent_id`, `ancestors` (ordered root → parent) and an optional `path` for display. The virtual root has `id: null`.

## Constraints

These constraints exist to ensure cross-platform compatibility, data integrity, and security:

- **Path length < 260 characters** - Required for compatibility with Windows/NTFS filesystems. Long paths can cause issues on Windows, so keeping total paths under 260 chars prevents portability problems.
- **Filename length <= 255 characters** - Matches common filesystem limits (ext4, NTFS, etc.) and prevents truncation/compatibility issues.
- **Reserved characters forbidden** - Filenames cannot contain `< > : " / \ | ? *`. These characters are reserved or illegal on various filesystems (especially Windows), so blocking them prevents creation of unportable/unusable files.
- **URL length ~2000 bytes** - Browser-facing read URLs are path-based, so very long URLs can hit browser/server limits. Deep nesting may need restructuring or user alerts. Mutations use UUIDs in the URL path or JSON body and are not affected.
- **Ownership/permission validation required** - All `FsNode` access must be validated against owner/permissions before backend operations to prevent [IDOR](security.md).
- **Tree integrity** - A directory cannot be a child of a file, and non-empty directories cannot be deleted directly (enforced by model constraints/logic). This maintains a consistent tree structure.

## Notes
- For deletion details, see [Recursive deletion/background jobs](recursive_deletion_background_jobs.md).
- For storage behavior, see [Storage backends](storage_backends.md).
- For API usage, see [API reference](../operations/api_reference.md).
