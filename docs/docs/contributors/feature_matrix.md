---
title: Feature Matrix
---

# Feature Matrix

This page is the single source of truth for what the application does, what is planned, and what is not planned.
Shipped changes are recorded in [Release notes](../releases/index.md).

## Current status

Early-stage proof of work. APIs, storage layout and configuration may change without
notice. Do not use Polyfile as the only copy of important data.

## Status definitions

- **Done** — shipped in a released version.
- **Planned** — committed or accepted work; see "Next release" and "Later" below.
- **Ideas** — not committed and not scheduled; may change or never be implemented.
- **N/A** — not applicable; Polyfile does not use this technology.

## Next release — 0.3.0

Items committed for the next release; they move to the [next release journal](../releases/next.md) as they are completed.

| Area | Feature |
| --- | --- |
| Authentication | Temporary IP ban after repeated failed logins |

Everything else committed for this release is tracked in the
[release journal](../releases/next.md).

## All features

| Area | Feature | Status | Notes |
| --- | --- | --- | --- |
| **Authentication** | Password-based login form | Done | Separate from Django admin login |
| **Authentication** | API key authentication | Done | HMAC-SHA256 hashed keys, managed via `create_api_key` |
| **Authentication** | Brute-force protection | Done | django-axes, IP + username lockouts |
| **Authentication** | Temporary IP ban after repeated failed logins | Planned | |
| **Authentication** | Password reset | Planned | |
| **Authentication** | OAuth2 / custom auth | Ideas | |
| **Storage** | Local filesystem backend (`FileSystemBackend`) | Done | Reference backend; out-of-the-box `local` key under `POLYFILE_DATA_DIR/storage` |
| **Storage** | Multiple backends per installation | Done | Any number of keys in `STORAGE_BACKENDS`, configurable via `.env`; nodes are placed by `resolve_storage_key(owner)` at creation |
| **Storage** | S3 / cloud backends | Planned | Via `django-storages` |
| **Storage** | Proxy storage (read from backend) | Planned | |
| **Storage** | Migration between backends | Planned | |
| **Storage** | Archives and previews on shared storage | Planned | Multi-node installs: `ARCHIVE_ROOT` and `POLYFILE_PREVIEW_DIR` are node-local today, so a ZIP built by one worker is not downloadable through another app node |
| **File browsing** | List files and directories | Done | Path-based API, paginated, sortable |
| **File browsing** | Directory archiving (download as zip) | Done | Async `run_archive_worker` |
| **File browsing** | Image preview | Done | In-browser |
| **File browsing** | Thumbnails in file lists (dashboard and share) | Done | WebP, lazy-loaded, `POLYFILE_PREVIEW_*` settings |
| **File browsing** | Responsive image renditions (small/medium/large) | Done | `srcset` in the image viewer |
| **File browsing** | Video thumbnails | Done | Optional; requires ffmpeg (`POLYFILE_PREVIEW_VIDEO_ENABLED`) |
| **File browsing** | Video playback in the file viewer | Done | Poster frame from the video preview + play button; the player is created lazily on play. Poster generation requires ffmpeg; playback itself does not |
| **File browsing** | PDF viewing | Done | Opens the signed download URL inline in a new browser tab; requires a signed public share or an authenticated session |
| **File browsing** | Text file editor | Done | Double-clicking a text file in the dashboard opens `/editor/<uuid>/` (CodeMirror 6: syntax highlighting, Ctrl/Cmd+S to save); Save is disabled while there are no unsaved changes and shows a brief "Saved" hint afterwards, and is hidden without write access; files over 5 MB still open as a download card |
| **File browsing** | Document (Office) previews and editing | Planned | Office documents fall back to a download card; online editors would be a separate integration |
| **File browsing** | Preview cache cleanup | Done | `purge_expired_previews` command, TTL + LRU byte cap |
| **File browsing** | Enhanced image zoom | Done | Focal zoom: wheel and pinch zoom toward the cursor / gesture midpoint |
| **File management** | Create directories | Done | |
| **File management** | Upload files | Done | Upload queue with progress monitor |
| **File management** | Download files | Done | Public shares with signed tokens |
| **File management** | Rename files and directories | Done | `PATCH /api/v1/fs-node/<uuid>/` |
| **File management** | Move files and directories | Done | `PATCH /api/v1/fs-node/<uuid>/` with `parent_id` |
| **File management** | Delete files and directories | Done | Trash system (30-day retention, configurable) |
| **File management** | Permanent deletion | Done | `DELETE` with `?permanent=true` |
| **File management** | Restore from trash | Done | Individual and bulk restore |
| **File management** | Empty trash | Done | Individual and bulk purge |
| **File management** | Storage management | Done | `/storage` page: own files with space breakdowns by type and state, including bytes awaiting permanent deletion |
| **File management** | Recursive deletion | Done | Async `run_deletion_worker`, batch processing |
| **File management** | Replace existing file | Done | `POST /api/v1/fs-node/touch` with `replace: true` |
| **File management** | Conflict handling | Done | Replace, skip, or retry |
| **File management** | Public shares | Done | Time-limited, revocable links |
| **File management** | Favorites | Done | Collapsible sidebar section; toggle star in the file list |
| **File management** | Public uploads | Planned | |
| **File management** | Sharing between users | Done | Folder grants with roles (viewer/editor), symlink aliases in the recipient's tree, copy to my files |
| **File management** | Space limits per user / storage / group | Done | Per-user quota policies (bytes, nodes, file size, shares, concurrent uploads), resolved via override → group → default policy; opt-in via `POLYFILE_QUOTA_ENABLED` (off by default) |
| **File management** | Access tokens with per-node permissions | Planned | |
| **File management** | User settings | Planned | |
| **File management** | Toasts for completed actions | Planned | |
| **File management** | Initial setup wizard | Planned | For the initial superuser |
| **File management** | Continuous session renewal | Planned | |
| **Search** | Search across file names and content | Planned | |
| **SPA** | Web file manager | Done | Mithril.js SPA, Bootstrap 5 |
| **SPA** | File type icons | Done | FontAwesome icons resolved by mime type, then extension (`core/utils/fileIcons.js`) |
| **SPA** | Keyboard shortcuts | Done | Ctrl/Cmd+click, Shift+click and Ctrl/Cmd+A multi-select; Delete/Shift+Delete remove dialog; arrow-key navigation with roving focus; Enter/Escape in modals; tinykeys |
| **SPA** | Right-click context menu | Planned | |
| **SPA** | JavaScript cleanup and style pass | Planned | |
| **SPA** | Internationalization | Planned | |
| **Background tasks** | Django management commands | Done | `run_deletion_worker`, `run_archive_worker`, `purge_expired_trash`, `purge_expired_previews` |
| **Background tasks** | Celery integration | N/A | Not used; tasks use Django management commands |
| **Background tasks** | Sending email | Planned | |
| **Security** | Path traversal protection | Done | Name validation rejects `.`, `..` and forbidden characters; path resolution stays within owner trees and configured backend locations |
| **Security** | IDOR protection | Done | `FsNode` access validated against owner |
| **Security** | Input sanitization of file names | Done | Cross-platform safe regex |
| **Security** | Signed download tokens | Done | HMAC-SHA256, Base36 encoded |
| **Security** | Share access validation | Done | Expiration, revocation, deleted nodes |
| **Security** | Brute-force protection | Done | django-axes, configurable |
| **Documentation** | Project docs (MkDocs + Sphinx) | Done | `docs/` and `sphinx-docs/` |
| **Administration** | Server status page (staff) | Done | `/admin/status/`: read-only cluster health from the shared DB — job backlogs, Django checks, storage backends, brute-force signals; entry in the admin sidebar |

## Ideas / under consideration

Not committed and not scheduled. These may change or never be implemented.

- Plugin system
- Photos and albums
- Native desktop and mobile sync applications

## Notes

- **Quotas and limits:** The `DIRECTORY_ARCHIVE_MAX_FILES` (10,000) and `DIRECTORY_ARCHIVE_MAX_SIZE` (10 GB) limits apply to the directory archive worker, NOT to user quotas. User space limits **are implemented** (per-user policies with groups and overrides, `GET /api/v1/quota/` + sidebar widget) but stay **disabled by default** until `POLYFILE_QUOTA_ENABLED=True` is set. Enforcement covers storage bytes, node count, per-file size, active public links and concurrent upload sessions; trash and retained scaffolding count towards the limits until physically deleted.

- **Nextcloud comparison:** When comparing with Nextcloud, distinguish between:
  - **Nextcloud self-hosted** (open-source core) — out-of-the-box features.
  - **Nextcloud Pro** (paid tier) — paid-only features.
  - **Nextcloud Office** (Collabora/OnlyOffice) — separate server, NOT bundled.

- **Documentation vs Application features:** Tools in `docs/` or `sphinx-docs/` (Sphinx, highlight.js) are for rendering project documentation only. They are **NOT** application features.

- **Database:** Polyfile2 supports PostgreSQL (recommended for high-load installations) and SQLite (suitable for low-load / personal installations). The choice is determined via `django-environ` and `DATABASE_URL`.

- **Theming:** Polyfile uses Bootstrap 5 with light/dark theme support. There is **NO dark theme out of the box** — it must be explicitly enabled/implemented.