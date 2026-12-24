# AGENTS.md - Polyfile2 Project Guidelines

## 1. Naming & Core Entities
To ensure consistency across the codebase, use the following naming conventions:

- **FsNode**: The primary entity representing both files and directories.
- **PurePosixPath**: Use `pathlib.PurePosixPath` for path manipulation logic to ensure consistent `/` separators regardless of the host OS.
- **FsBackend**: The base suffix for all storage provider implementations (e.g., `S3FsBackend`, `FTPFsBackend`).
- **FileSystemBackend**: The specific name for the backend that interacts with the local/native file system.

## 2. Agent Roles
- **Backend/Storage Expert**: Responsible for the `FileSystemBackend` logic, storage provider integrations, path manipulation, and database operations related to file metadata.
- **Frontend/UI Expert**: Responsible for the SPA (Mithril.js), state management, and ensuring the UI correctly reflects the `FsNode` structure using Bootstrap 5 components.
- **Security Auditor**: A specialized "review mode" for agents. Every new feature must be checked for:
    - Path Traversal vulnerabilities (ensuring users cannot escape their designated storage roots).
    - IDOR (ensuring users can only access/modify nodes they own or have permissions for).
    - Input sanitization of file names.

## 2.5 Development Workflow

- **Simple/obvious tasks** (typos, single-method additions, test fixes, one-line config changes): implement directly.
- **Complex/architectural tasks** (new endpoints, schema changes, new integrations, multi-file refactors):
  1. **Plan first** — produce a numbered implementation plan with file-level changes, dependencies, and test strategy.
  2. **Discuss with the user** — present the plan, wait for feedback or approval.
  3. **Implement step-by-step** — follow the approved plan; if a step proves wrong, update the plan and re-confirm before continuing.
- **Scope judgment**: if you are unsure whether a task is "simple" or "complex", default to the complex path — a 2-minute plan saves hours of rework.
- **Commits require human review**: NEVER create a git commit on your own initiative — and do not run any other git commands (`git add`, staging, `reset`, `restore`) until an explicit approval from a human has been given ("commit", "ship it", "да, коммитим"). Present the diff of the working tree and wait. Approval of a *plan* is not approval of a *commit*; passing tests are not approval either. If unsure whether approval was given, ask again.

## 3. Project Constraints & Security
To ensure cross-platform compatibility (Windows, macOS, Linux, and Cloud Storage), all operations must respect these limits:

- **Path Length**: Maximum total path length should be kept under **260 characters** (compatibility with Windows/NTFS).
- **Filename Length**: Maximum length for a single filename is **255 characters**.
- **Character Restrictions**: Filenames must not contain reserved characters: `< > : " / \ | ? *`. We will use a cross-platform safe regex to enforce this.
- **URL Limits**: Since we use a Path-based API, we must monitor total URL length (limit ~2000 bytes). For very deep nesting, we may need to implement logic to alert the user or suggest restructuring.
- **Security**: All `FsNode` access must be validated against the owner/permissions before any backend operation. Authentication endpoints (login form and API-key authentication) are protected against brute-force attacks using django-axes; configure `AXES_*` environment variables as needed.

## 4. Tech Stack
- **Backend**: Django (Standard Views), Marshmallow (Serialization/Deserialization).
- **Frontend**: Mithril.js, Bootstrap 5 (Package Manager: `npm`). Keyboard shortcuts are bound with `tinykeys` (printable-letter shortcuts must use `event.code`-style names, e.g. `KeyA`, to stay layout-independent).
- **Frontend Testing**: Vitest.
- **Build Tool**: Webpack.
- **Database**: SQLite (development), PostgreSQL (production).
- **API Location**: Main file management APIs are in `polyfile/apps/storage/api.py`; generic API components are in `polyfile/core/rest`.

### Tech Stack Notes

- **Documentation vs Application features:** `highlight.js` (and other dependencies in `sphinx-docs/`) are used ONLY for rendering project documentation (README, generated HTML). They are **NOT** exposed in the file manager UI. The presence of such libraries in `docs/` does **NOT** mean the application has that feature for end-users.
- **Workers vs Celery:** Background tasks are implemented as Django management commands (`run_deletion_worker`, `run_archive_worker`, `purge_expired_trash`). There is **NO Celery** integration.
- **Database:** Polyfile2 supports PostgreSQL (recommended for high-load installations) and SQLite (suitable for low-load / personal installations). The choice is determined via `django-environ` and `DATABASE_URL`.
- **Theming:** Polyfile uses Bootstrap 5 and includes light/dark theme support. However, there is **NO dark theme out of the box** — this must be explicitly enabled/implemented by the user or contributor.

## 5. Development Standards
- **Testing**:
    - **Backend**: Use `django.test` and `unittest`.
    - **Frontend**: Use `vitest` for unit and integration tests.
    - Use `factory-boy` for dynamic fixture creation.
    - Use file-based fixtures for large, static datasets where appropriate.
    - **Mandatory**: Every new feature must include tests. Existing tests must be updated/fixed when code changes.
- **Packaging**:
    - The build backend is `hatchling` (PEP 517); `python -m build` and `uv build` are equivalent frontends.
    - Run the production frontend build (`npm run build` in `frontend/`) and the docs build (`mkdocs build --strict`) before `python -m build`; a build hook rejects artifacts without `polyfile/web_assets/`, `polyfile/webpack-stats.json`, or `polyfile/docs/index.html`.
    - Built docs are distributed inside `polyfile/docs/`; the Markdown sources in `docs/` are not packaged.
    - `make assets`, `make dist`, and `make dist-check` are the canonical commands.
    - Runtime data (database, collected static, media) must go to `POLYFILE_DATA_DIR`, never into the installed package.
- **Coverage**:
    - **Backend**: Run `coverage run manage.py test` to ensure high test coverage.
    - **Frontend**: Run `npm run test:coverage` to ensure high test coverage.

### 5.5 Feature Verification Protocol

Before asserting that a feature exists or does not exist, verify it against the actual codebase.

**Required evidence for feature claims:**
- **Concrete file path + line number** where the feature is implemented or explicitly documented.
- **Avoid extrapolation** from documentation dependencies. The presence of `highlight.js`, `sphinx-docs/`, or any library in `docs/` does NOT mean the application exposes that feature to end-users. Sphinx dependencies are for rendering project documentation, not for exposing functionality.
- **Distinguish between "documentation features" and "application features":**
  - **Documentation features** — tools used in `docs/` or `sphinx-docs/` for rendering the project's own documentation (Sphinx, highlight.js, MkDocs). These are NOT application features.
  - **Application features** — functionality actually exposed to end-users through the UI, API, or native clients.
- **Consult the [Feature Matrix](docs/docs/contributors/feature_matrix.md)** for a complete overview of all features (done, planned, not planned). Use this as the primary reference for feature existence and status.
- **When uncertain, explicitly state** "Need to verify against codebase" rather than asserting a feature exists or doesn't.
- **For competitor comparisons**, distinguish between:
  - **Built-in** — included with purchase/installation.
  - **Plugin/Extension** — requires additional setup or third-party software.
  - **Enterprise-only** — requires a higher-tier license.
- **Exception Handling**:
    - **Never** use a bare `except Exception:`.
    - Use specific exceptions: `PolyfileError`, `StorageBackendError`, or standard Django exceptions (e.g., `PermissionDenied`, `NotFoundError`).
    - Exceptions must provide clear, actionable messages.
- **Code Style**: Follow standard PEP 8. Use type hints where possible, especially in `FsBackend` method signatures.
- **Module constants**: module-level constants (`Final`) are declared at the top of the file with the other constants, never between functions.
- **Quotes**: Use double quotes (`"`) for strings as the project standard; we are gradually transitioning away from single quotes.

## 6. Core Architecture & Logic

### Versioning Context
- Maintain the distinction between `polyfile` and `polyfile2` for versioning/migration purposes.

### Module Layering (storage app)
- `schemas.py` is the top layer: it imports the services (`storage_usage_service`, `search_service`, `preview_service`) to build response fields. Nothing below it may import `schemas` — doing so creates import cycles.
- Shared domain constants and pure rules live in `constants.py` / `naming.py`, never in `schemas.py`.
- Only the HTTP entry points may import `schemas`: `api.py`, `views.py`, `node_access_api.py`, `urls.py`, `admin.py`, and `schemas.py` itself.
- The contract is enforced by `tests/test_import_layering.py` (an AST scan that also catches function-level imports).
- Deferred (function-level) imports are legitimate only for: `TYPE_CHECKING` blocks, optional dependencies (`boto3`, `debug_toolbar`), the request-time accounts→storage decoupling (`accounts/api.py`), and entry points — not for masking cycles.

### Signed Tokens
- The system uses a signed token mechanism for sharing.
- **Security**: Uses HMAC-SHA256 for signatures.
- **Encoding**: Tokens are Base36 encoded.
- **Scope**: Fully implemented for public share downloads. Implementation details (truncation, etc.) must remain consistent with the established spec in `docs/implementation_plan_signed_tokens.md`.

### FsNode Identity & Mutations
- **UUID Identity**: `FsNode.id` (UUID) is the canonical identifier for all mutations:
    - **Create**: `parent_id` + `name`.
    - **Rename**: `PATCH /api/v1/fs-node/<uuid:node_id>/` with `{name}`. Changes only the leaf name; UUID, parent, type, object key, and public share links remain unchanged. For a symlink this renames the recipient's link, never the target.
    - **Move**: `PATCH /api/v1/fs-node/<uuid:node_id>/` with `{parent_id}`. Changes only the parent; leaf name, UUID, type, object key, public shares, and the whole subtree stay unchanged. `modified_at` is not touched. Within one owner it is a plain re-parent; across a sharing boundary (`transfer_subtree`) the owner changes with one `UPDATE owner` — bytes never move between storages.
    - **Delete**: `DELETE /api/v1/fs-node/<uuid:node_id>/`. Permanent deletion (`?permanent=true`) is reserved for the tree owner; foreign nodes answer `404` (IDOR).
    - **Copy**: `POST /api/v1/fs-node/<uuid:node_id>/copy` with `{parent_id?}` (default: the caller's root). Duplicates rows and physical objects (fresh object keys, destination owner's storage/quota); shares, grants, favorites and upload sessions are not copied; symlinks inside the source are skipped; viewer access suffices on the source. The dashboard copies selections one node at a time through this endpoint (frontend queue + progress monitor).
    - **Share**: `POST /api/shares/` with `node_id`. Sharing a symlink is rejected (no nested sharing).
- **Validations**:
    - Active siblings must stay unique (`409 FsNodeExistsError` with `existing_node_id`).
    - Trashed/tombstoned names do not block new names.
    - Destination for moves must be an active directory the actor may write to; a parent behind an alias dereferences to its `link_target` (owner/storage/quota of the target owner).
    - Moving to current parent is a no-op. Across owners a subtree always moves: trash entries, rows mid permanent deletion and shared folder links are first detached to the root of their own tree (they keep their `owner`, `trashed_by` and deletion job), so only live data changes hands. The moved root changes `parent` and `owner` in one `UPDATE` (root names are unique per owner, so an intermediate state would collide).
- **Symlinks** (`type="symlink"`, `link_target` FK, mime `inode/symlink`): navigation-only nodes living in the recipient's own tree; they have no DB children and are never trashed, tombstoned or counted in the node quota. `is_directory` is `True` for them.

### Previews / Thumbnails
- **Service**: `polyfile/apps/storage/preview_service.py`. Variants (longest edge, px): `thumb` 256, `small` 960, `medium` 1920, `large` 3840; output is WebP via Pillow.
- **Cache**: never configured user `STORAGE_BACKENDS`. Files live behind `PreviewBackend` (`polyfile/apps/storage/preview_backends/`) and are indexed in `PreviewEntry` (`content_key`, `variant`, `size`, `created_at`, `last_accessed_at`, `backend`). `POLYFILE_PREVIEW_BACKEND` selects the active backend: built-in `local` (`LocalPreviewBackend`, `<variant>/<content_key>.webp` under `POLYFILE_PREVIEW_DIR`, default `POLYFILE_DATA_DIR/previews`), built-in `s3` (`S3PreviewBackend`, optional `polyfile[s3]` extra, `POLYFILE_PREVIEW_S3_*` settings, stream or presigned redirect), or a dotted path to a custom `PreviewBackend` subclass. `PreviewEntry.backend` stores the built-in alias or the custom dotted path so `purge_expired_previews` can still reach old objects after the active backend changes. Key = content fingerprint (`FsNode.md5`, fallback `<uuid>_<modified_at timestamp>`), so renames/moves keep URLs stable and replacements invalidate implicitly. Served URLs carry a strong ETag (the content key); cache hits update `last_accessed_at` (throttled to once per `ACCESS_TOUCH_INTERVAL`, 5 minutes), which drives TTL/LRU cleanup. `get_preview` returns `PreviewResource` = `PreviewStream(stream)` or `PreviewRedirect(url)`, and `preview_response` builds the shared 304/redirect/`FileResponse` answer.
- **Endpoints**: `GET /api/v1/fs-node/<uuid>/preview/<variant>/` (owner-only) and signed `GET /s/preview/<token>/<node_id>/<variant>/<time_offset>/<signature>/` (reuses the download-token scheme; 1-hour expiry).
- **Schema**: `FsNodeItemSchema.preview_urls` maps variant → URL; `ShareFsNodeItemSchema` overrides it to build signed share URLs. Empty `{}` for non-previewable nodes (directories, non-image/video, or when disabled).
    - **Contract**: `preview_urls` is the server's answer to *"which previews exist and at which addresses"*, **not** a convenience shortcut for `<uuid>`. Do not remove it as "derivable" and do not build these URLs client-side:
        - In share listings the URL embeds `<time_offset>/<signature>` (HMAC-SHA256 over `share_token|fs_node_id|time_offset`, 1-hour expiry), which a client cannot compute.
        - The key set encodes server-side previewability (`preview_service.preview_variants_for`): mime type, `POLYFILE_PREVIEW_ENABLED`, and for video the presence of ffmpeg in `PATH`. Re-implementing this in JS would create a second, drifting copy of the policy.
        - The URL shape is a contract: a future content-keyed/CDN layout only needs to change `reverse()` in the schema.
        - Consumers: `frontend/core/components/FsNodeItemView.js` (thumbnail), `frontend/core/components/ImageViewerModal.js` (`srcset`).
- **Generation**: lazy on first request. Single-flight uses a per-key DB lease (`PreviewGenerationLease`, `LOCK_STALE_SECONDS` = 600 s, fail-open on DB errors, released by owner token; the lock is an optimization, previews are content-addressed) plus host-local generation slots (`.slots/slot-<n>.lock`, `POLYFILE_PREVIEW_MAX_CONCURRENT`, default `10`, `0` = unlimited). Files are generated into a temp dir and published through `backend.save` (local: atomic `*.part` → `os.replace`). A request that finds the key lease busy or all slots busy gets `423 Locked` + `Retry-After` + `Cache-Control: no-store` immediately instead of waiting; the frontend retries `<img>` loads with growing delays. Videos only when `POLYFILE_PREVIEW_VIDEO_ENABLED=true` and ffmpeg is in PATH (frame extracted via stdin streaming, so remote backends work).
- **Cleanup**: `manage.py purge_expired_previews` (cron/systemd, supports `--dry-run`) — TTL sweep (`POLYFILE_PREVIEW_TTL`, default `10d`) and LRU eviction until under `POLYFILE_PREVIEW_CACHE_MAX_BYTES` (binary units, `0` = unlimited) are decided from `PreviewEntry`; the active backend also removes unindexed stray files (`*.part`/`*.lock` and legacy preview files without an index row) older than `PART_FILE_GRACE`. `.slots` is skipped. Legacy files are adopted into the index on their first cache hit.
- **Settings**: `POLYFILE_PREVIEW_ENABLED` (default on), `POLYFILE_PREVIEW_DIR`, `POLYFILE_PREVIEW_BACKEND`, `POLYFILE_PREVIEW_TTL`, `POLYFILE_PREVIEW_CACHE_MAX_BYTES`, `POLYFILE_PREVIEW_MAX_CONCURRENT`, `POLYFILE_PREVIEW_VIDEO_ENABLED`, `POLYFILE_PREVIEW_VIDEO_FFMPEG_PATH`, `POLYFILE_PREVIEW_S3_*` (`BUCKET`, `PREFIX`, `REGION`, `ENDPOINT_URL`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`, `ADDRESSING_STYLE`, `REDIRECT`, `URL_TTL`); durations/sizes use the existing `polyfile/core/utils.py` parsers (`10d`, `1GB`, `1h`). S3 orphan objects after crashes are not swept by code — rely on `PreviewEntry` purge and an optional bucket Lifecycle rule.

### Trash System
Entries live for `POLYFILE_TRASH_TTL_DAYS` (default 30). `FsNode` tracks state via `trashed_at`, `trashed_by`, `trash_batch_id`, `trash_purge_after`, and `trash_retained_at`.
- **States**:
    - **Active**: All timestamps NULL. Visible in file manager.
    - **Trashed**: `trashed_at` set. Visible only in trash. Subtree of one DELETE shares one `trash_batch_id`. `trashed_by` records who removed the entry — for entries trashed inside a foreign tree (editor recipient) this is the recipient, not the owner.
    - **Retained Scaffolding**: `trash_retained_at` set. Directories kept only as a path to trashed descendants; invisible everywhere.
- **Lifecycle**:
    - `trash_fs_node`: Marks subtree with fresh batch, sets `trashed_by` on it, revokes shares, cancels `TempUpload`s, releases archive manifests. Shared folder links are never trashed: links inside the subtree (or pointing into it) are deleted at once. (Synchronous `200`).
    - `restore_fs_node`: Returns node to exact path. Retained ancestors are un-hidden. Same-name active directory is **merged** (children re-parented, scaffolding deleted); same-name file forces a rename `name (N)`. Accepted grants on restored nodes re-materialize the recipients' aliases.
    - `purge_trash_entry` / `empty_trash`: Owner-only (purging an entry of a foreign tree is `404`; `empty_trash` never purges `trashed_by`-visible entries). Purge entry's own batch only. Nested trash entries survive.
    - `reap_trash_scaffolding`: Bottom-up deletion of retained directories with no children.
    - **Transfer**: a cross-owner move never blocks on trash. Every entry inside the subtree is detached to the root of its owner's tree (`parent = NULL`, `owner`/`trashed_by`/batch/TTL unchanged), so it stays visible and purgeable for its owner and restores at the root instead of the old (transferred) location.
- **Visibility**: `GET /api/v1/trash/` lists the user's own entries **and** entries the user trashed inside foreign trees (`Q(owner) | Q(trashed_by)`); `TrashEntrySchema` reports `owner`, `trashed_by`, `is_shared`, `can_purge`.
- **API**:
    - `DELETE /api/v1/fs-node/<uuid:node_id>/`: `200` trash; `?permanent=true` → `202 {job_id}` (owner only).
    - `GET /api/v1/trash/`: `200 {"entries": [...]}` (newest first).
    - `POST /api/v1/trash/<uuid>/restore`: `200 {node, restored_entries, notices}` (owner or `trashed_by`).
    - `DELETE /api/v1/trash/<uuid>/`: `202 {job_id, status}` (owner only).
    - `POST /api/v1/trash/empty`: `202 {job_ids}` (own entries only).

### Personal Sharing (user-to-user)
Folder sharing without public links: the recipient gets a navigation-only symlink node ("alias") in their own tree, while authorization stays in the grant.
- **Model**: `NodeAccessGrant` (`node` = shared directory, `user` = recipient, `role` viewer/editor, `state` pending/accepted/declined/left, `link_node` OneToOne → the alias). Grants **never expire** (unlike public `SharedNode` links); revoked/expired/unavailable are derived display statuses, and pending offers expire via `POLYFILE_SHARING_OFFER_TTL_DAYS` (default 30d) without a worker. State machine: `pending → accepted → left | declined`; revoke sets `revoked_at`, re-issuing returns the grant to `pending`.
- **Resolver** (`polyfile/apps/storage/resolver.py`): every mutation/listing goes through it — `resolve_node` (operate on the node itself, alias stays alias) vs `resolve_write_dir` (alias → `link_target`; owner/storage/quota of the target owner; viewer grants get `403`, missing grants `404`). `resolve_path_with_links` walks paths across the alias boundary; breadcrumbs are the user's own chain + the alias + the target chain below the target.
- **Alias lifecycle**: `accept` → alias created in the recipient's root (dedup `name (N)`, mime `inode/symlink`, no node-quota cost); `revoke`/`leave`/block → alias deleted immediately (no tombstones, no trash entry); trash/purge/permanent delete of the target → alias deleted, the grant stays `accepted` and shows `unavailable`; trash restore → alias re-materialized (`materialize_grant_alias`, also exposed as `manage.py materialize_access_grants` and the data migration `0009`).
- **Boundary rules**: alias lives only in the recipient's physical tree (never inside a share); sharing a symlink is rejected; cross-owner move uses `transfer_subtree` (owner `UPDATE` + quota move + revoking public shares/grants/favorites inside the subtree; no byte transfer); moving an alias into a share is rejected, while an alias *inside* a transferred folder is lifted to the recipient's root (`name (N)`) — a link never lands in a tree without the grant. Trash entries and rows mid permanent deletion inside the transferred folder are likewise detached to the root of their owner's tree.
- **Quota**: uploads/creates inside a shared folder consume the folder **owner's** bytes/nodes (`save_upload` charges `fs_node.owner`); aliases are excluded from `calculate_usage`.
- **Limits**: offers per day/pair/recipient (`POLYFILE_SHARING_MAX_PENDING_*`), neutral refusal for blocked recipients or `who_can_share=nobody`, block tears down sharing symmetrically. Feature switch `POLYFILE_SHARING_DISABLED` (API answers `404`).
- **Legacy**: `/sharing/folders/<uuid>` redirects to the alias path in `/files/<path>` (or the folders list).

### Recursive Deletion
- **Mechanism**: Asynchronous background deletion using `FsNodeDeletionJob`.
- **Process**: Jobs identify the subtree root by `root_node_uuid` + `root_node_name`.
- **Worker**: `run_deletion_worker` processes deletions in batches using a leaf-first strategy.
- **Algorithm**: `utils.mark_subtree_for_deletion` partitions the subtree into *doomed* (tombstoned), *protected* (trash entries of foreign batches, retained scaffolding, mid-purge rows), and *retained ancestors*. Symlinks inside a deleted subtree are never doomed: they are deleted immediately and their grants marked `left`.

### Listing & Pagination
- **Endpoints**: `GET /api/v1/fs-node/` (path or UUID) and `GET /api/shares/detail/<token><path>`.
- **Parameters**: `limit` (200-1000), `sort` (`name`, `size`, `created_at`, `modified_at`), `order` (`asc`/`desc`), `cursor` (opaque).
- **Canonical Order**: Directories and symlinks first (rank), then sort key, then `LOWER(name)`, `name`, `id` tiebreakers.
- **Response**: Includes `current`, `ancestors` (clipped at share root; through an alias: own chain + alias + target chain below the target), one page of `children`, and `next_cursor`. Node items carry `link_target_id`/`link_state` (`ok`/`broken`); `access` exposes `is_link` and capability flags.

### Upload Queue & Replacement
- **UploadManager.js**: Sequential uploads, per-file states (`queued`, `creating`, `uploading`, `conflict`, `error`, `done`, `canceled`), byte-weighted progress.
- **Replacement**: `POST /api/v1/fs-node/touch` with `replace: true` reuses existing file node (UUID/Shares) but replaces content.
- **Conflict Handling**: `409 FsNodeExistsError` includes `existing_node_id` and `existing_type`.

### Copy Queue
- **CopyManager.js**: Sequential per-node copies through `POST /api/v1/fs-node/<uuid:node_id>/copy`; states `queued`, `copying`, `done`, `error`, `canceled`. Progress is counted by items (`item i of N`, no inner-folder or byte progress). The queue pauses on the first error (`Retry`/`Skip`) and `cancelAll` stops between items — the in-flight request is not aborted, because the server finishes (and commits) the copy it already started.
- **Monitor**: copies reuse `UploadMonitor` through the manager contract (`jobs`, `status`, `percent`, `progressText`, `labels`): the docked panel on desktop, `UploadMonitorModal` where the panel is hidden (below `md`). The "Copy to" picker only enqueues the selection and closes, so no second modal is opened on top of a closing one.

### 6.X Comparison Accuracy Guidelines

When comparing Polyfile against competitors (Nextcloud, file.io, etc.), follow these rules:

- **Never** claim a feature exists without citing the specific file path and line number where it is implemented or the specific documentation section that describes it.
- **For "not implemented" features**, explicitly state whether they are **planned** (referencing `docs/docs/contributors/feature_matrix.md`) or **never planned**.
- **For competitor features**, do not assume features are included without verification. Some features require additional server software (e.g., Collabora/OnlyOffice for document editing) and are not bundled with the core application.
- **Do not conflate** technical stack features (Django, Mithril.js, Bootstrap 5, highlight.js) with user-facing features. The fact that a project uses a library does not mean it has a specific feature — you must verify the actual implementation.
- **When comparing with Nextcloud**, explicitly distinguish between:
  - **Nextcloud self-hosted** (open-source core) — what is included out-of-the-box.
  - **Nextcloud Pro** (paid tier) — what is included with the paid license.
  - **Nextcloud Office** (Collabora/OnlyOffice) — a separate server that must be deployed independently; it is **NOT** bundled with Nextcloud.
- **Do not confuse** project-level tooling (Sphinx, highlight.js, MkDocs) with application-level features. Document the dependency location when mentioning such tools.
- **Quotas and limits**: Only mention quotas/limits if they are actually implemented. The `DIRECTORY_ARCHIVE_MAX_FILES` (10,000) and `DIRECTORY_ARCHIVE_MAX_SIZE` (10 GB) limits apply to the directory archive worker, NOT to user quotas. The feature matrix mentions "Space limits per user, storage and group" as a **planned** feature — it is **NOT** currently implemented.

## 7. Frontend Component Standards
- **Named Exports**: Always use named exports for components instead of default exports.
  - *Correct:* `export const FsNodeEmptyDirectoryView = () => { ... };`
  - *Incorrect:* `export default FsNodeEmptyDirectoryView;`
- **Mount root**: `m.route()` must mount into a dedicated container element (`apps/dashboard/index.js`, `apps/public_share/index.js`), never into `document.body`. The server templates leave whitespace text nodes around the script tags in `<body>`; such an untracked node breaks Mithril's sibling-walk removal on route changes and the last DOM node of the old page (e.g. a modal backdrop) stays in the DOM forever.
- **Linting**: For all frontend changes, ensure code complies with ESLint rules. Run `npx eslint .` within the `frontend/` directory to check for errors before finalizing work.
- **File type icons**: List icons are resolved by `getFsNodeIconClass()` (`frontend/core/utils/fileIcons.js`) — mime type first, file extension as fallback, `fa-file` as the default. Extend the maps there instead of adding icon logic to components.
- **Spinners inside buttons**: A button that shows loading state renders the spinner as its first child, before the label (e.g. `RemoveFsNodeModal`). Use `<Spinner class="spinner-border-sm me-1">` from `core/ui-kit/spinner`; do not append the spinner after the text.

## Architecture & Context
The `LLMs.md` file was consolidated into this document to serve as the primary source of truth for project architecture, core specifications, and key implementation details.
