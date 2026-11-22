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
- **Quotes**: Use double quotes (`"`) for strings as the project standard; we are gradually transitioning away from single quotes.

## 6. Core Architecture & Logic

### Versioning Context
- Maintain the distinction between `polyfile` and `polyfile2` for versioning/migration purposes.

### Signed Tokens
- The system uses a signed token mechanism for sharing.
- **Security**: Uses HMAC-SHA256 for signatures.
- **Encoding**: Tokens are Base36 encoded.
- **Scope**: Fully implemented for public share downloads. Implementation details (truncation, etc.) must remain consistent with the established spec in `docs/implementation_plan_signed_tokens.md`.

### FsNode Identity & Mutations
- **UUID Identity**: `FsNode.id` (UUID) is the canonical identifier for all mutations:
    - **Create**: `parent_id` + `name`.
    - **Rename**: `PATCH /api/v1/fs-node/<uuid:node_id>/` with `{name}`. Changes only the leaf name; UUID, parent, type, object key, and public share links remain unchanged.
    - **Move**: `PATCH /api/v1/fs-node/<uuid:node_id>/` with `{parent_id}`. Changes only the parent; leaf name, UUID, type, object key, public shares, and the whole subtree stay unchanged. `modified_at` is not touched.
    - **Delete**: `DELETE /api/v1/fs-node/<uuid:node_id>/`.
    - **Share**: `POST /api/shares/` with `node_id`.
- **Validations**:
    - Active siblings must stay unique (`409 FsNodeExistsError` with `existing_node_id`).
    - Trashed/tombstoned names do not block new names.
    - Destination for moves must be an active owned directory on the same storage.
    - Moving to current parent is a no-op.

### Previews / Thumbnails
- **Service**: `polyfile/apps/storage/preview_service.py`. Variants (longest edge, px): `thumb` 256, `small` 960, `medium` 1920, `large` 3840; output is WebP via Pillow.
- **Cache**: local disk only (`POLYFILE_PREVIEW_DIR`, default `POLYFILE_DATA_DIR/previews`), never user `FsStorage` backends. Key = content fingerprint (`FsNode.md5`, fallback `<uuid>_<modified_at timestamp>`), so renames/moves keep URLs stable and replacements invalidate implicitly. Served URLs carry a strong ETag (the content key); cache hits bump `mtime` via `os.utime`, which doubles as the last-used marker (atime is unreliable, especially on Windows).
- **Endpoints**: `GET /api/v1/fs-node/<uuid>/preview/<variant>/` (owner-only) and signed `GET /s/preview/<token>/<node_id>/<variant>/<time_offset>/<signature>/` (reuses the download-token scheme; 1-hour expiry).
- **Schema**: `FsNodeItemSchema.preview_urls` maps variant → URL; `ShareFsNodeItemSchema` overrides it to build signed share URLs. Empty `{}` for non-previewable nodes (directories, non-image/video, or when disabled).
    - **Contract**: `preview_urls` is the server's answer to *"which previews exist and at which addresses"*, **not** a convenience shortcut for `<uuid>`. Do not remove it as "derivable" and do not build these URLs client-side:
        - In share listings the URL embeds `<time_offset>/<signature>` (HMAC-SHA256 over `share_token|fs_node_id|time_offset`, 1-hour expiry), which a client cannot compute.
        - The key set encodes server-side previewability (`preview_service.preview_variants_for`): mime type, `POLYFILE_PREVIEW_ENABLED`, and for video the presence of ffmpeg in `PATH`. Re-implementing this in JS would create a second, drifting copy of the policy.
        - The URL shape is a contract: a future content-keyed/CDN layout only needs to change `reverse()` in the schema.
        - Consumers: `frontend/core/components/FsNodeItemView.js` (thumbnail), `frontend/apps/dashboard/image_viewer.js` (`srcset`).
- **Generation**: lazy on first request with per-key `O_EXCL` lock files and atomic `*.part` → `os.replace` publish. Videos only when `POLYFILE_PREVIEW_VIDEO_ENABLED=true` and ffmpeg is in PATH (frame extracted via stdin streaming, so remote backends work).
- **Cleanup**: `manage.py purge_expired_previews` (cron/systemd, supports `--dry-run`) — TTL sweep (`POLYFILE_PREVIEW_TTL`, default `10d`), then LRU eviction until under `POLYFILE_PREVIEW_CACHE_MAX_BYTES` (binary units, `0` = unlimited), plus stray `*.part`/`*.lock` removal.
- **Settings**: `POLYFILE_PREVIEW_ENABLED` (default on), `POLYFILE_PREVIEW_TTL`, `POLYFILE_PREVIEW_CACHE_MAX_BYTES`, `POLYFILE_PREVIEW_VIDEO_ENABLED`, `POLYFILE_PREVIEW_VIDEO_FFMPEG_PATH`; durations/sizes use the existing `polyfile/core/utils.py` parsers (`10d`, `1GB`).

### Trash System
Entries live for `POLYFILE_TRASH_TTL_DAYS` (default 30). `FsNode` tracks state via `trashed_at`, `trash_batch_id`, `trash_purge_after`, and `trash_retained_at`.
- **States**:
    - **Active**: All timestamps NULL. Visible in file manager.
    - **Trashed**: `trashed_at` set. Visible only in trash. Subtree of one DELETE shares one `trash_batch_id`.
    - **Retained Scaffolding**: `trash_retained_at` set. Directories kept only as a path to trashed descendants; invisible everywhere.
- **Lifecycle**:
    - `trash_fs_node`: Marks subtree with fresh batch, revokes shares, cancels `TempUpload`s, releases archive manifests. (Synchronous `200`).
    - `restore_fs_node`: Returns node to exact path. Retained ancestors are un-hidden. Same-name active directory is **merged** (children re-parented, scaffolding deleted); same-name file forces a rename `name (N)`.
    - `purge_trash_entry` / `empty_trash`: Purge entry's own batch only. Nested trash entries survive.
    - `reap_trash_scaffolding`: Bottom-up deletion of retained directories with no children.
- **API**:
    - `DELETE /api/v1/fs-node/<uuid:node_id>/`: `200` trash; `?permanent=true` → `202 {job_id}`.
    - `GET /api/v1/trash/`: `200 {"entries": [...]}` (newest first).
    - `POST /api/v1/trash/<uuid>/restore`: `200 {node, restored_entries, notices}`.
    - `DELETE /api/v1/trash/<uuid>/`: `202 {job_id, status}`.
    - `POST /api/v1/trash/empty`: `202 {job_ids}`.

### Recursive Deletion
- **Mechanism**: Asynchronous background deletion using `FsNodeDeletionJob`.
- **Process**: Jobs identify the subtree root by `root_node_uuid` + `root_node_name`.
- **Worker**: `run_deletion_worker` processes deletions in batches using a leaf-first strategy.
- **Algorithm**: `utils.mark_subtree_for_deletion` partitions the subtree into *doomed* (tombstoned), *protected* (trash entries of foreign batches, retained scaffolding, mid-purge rows), and *retained ancestors*.

### Listing & Pagination
- **Endpoints**: `GET /api/v1/fs-node/` (path or UUID) and `GET /api/shares/detail/<token><path>`.
- **Parameters**: `limit` (200-1000), `sort` (`name`, `size`, `created_at`, `modified_at`), `order` (`asc`/`desc`), `cursor` (opaque).
- **Canonical Order**: Directories first (rank), then sort key, then `LOWER(name)`, `name`, `id` tiebreakers.
- **Response**: Includes `current`, `ancestors` (clipped at share root), one page of `children`, and `next_cursor`.

### Upload Queue & Replacement
- **UploadManager.js**: Sequential uploads, per-file states (`queued`, `creating`, `uploading`, `conflict`, `error`, `done`, `canceled`), byte-weighted progress.
- **Replacement**: `POST /api/v1/fs-node/touch` with `replace: true` reuses existing file node (UUID/Shares) but replaces content.
- **Conflict Handling**: `409 FsNodeExistsError` includes `existing_node_id` and `existing_type`.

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
- **Linting**: For all frontend changes, ensure code complies with ESLint rules. Run `npx eslint .` within the `frontend/` directory to check for errors before finalizing work.
- **File type icons**: List icons are resolved by `getFsNodeIconClass()` (`frontend/core/utils/fileIcons.js`) — mime type first, file extension as fallback, `fa-file` as the default. Extend the maps there instead of adding icon logic to components.

## Architecture & Context
The `LLMs.md` file was consolidated into this document to serve as the primary source of truth for project architecture, core specifications, and key implementation details.
