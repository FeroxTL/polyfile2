# Environment Variables

This document lists the environment variables read via `django-environ` in
`polyfile/core/settings.py`. A `.env` file is loaded from the current working directory by
default; use `POLYFILE_ENV_FILE` to point to another file.

## Core Django Settings

| Variable                | Type   | Default                                    | Description                                                                                                                                            |
|-------------------------|--------|--------------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------------|
| `SECRET_KEY`            | `str`  | dev fallback (`DEBUG=True` or tests)       | Secret key used for cryptographic signing. **Required in production**: startup fails with `ImproperlyConfigured` when it is missing and `DEBUG=False`. |
| `API_KEY_HASH_KEY`      | `str`  | `SECRET_KEY`                               | Pepper for API-key HMAC digests. Set separately to rotate keys independently.                                                                          |
| `DEBUG`                 | `bool` | `True` if `runserver` is in `sys.argv`     | Enables debug mode. In production, set to `False` and configure `ALLOWED_HOSTS`.                                                                       |
| `ALLOWED_HOSTS`         | `list` | `['localhost', '127.0.0.1']`               | List of allowed host/domain names. When `DEBUG=False`, this must be properly configured.                                                               |
| `DATABASE_URL`          | `str`  | `sqlite:///<POLYFILE_DATA_DIR>/db.sqlite3` | Database connection URL. Supports SQLite, PostgreSQL, MySQL, and others.                                                                               |
| `SESSION_COOKIE_SECURE` | `bool` | `not DEBUG`                                | Send the session cookie only over HTTPS. Set to `False` for plain-HTTP intranets.                                                                      |
| `CSRF_COOKIE_SECURE`    | `bool` | `not DEBUG`                                | Same policy for the CSRF cookie.                                                                                                                       |

## Runtime Paths

| Variable            | Type   | Default                      | Description                                                                                   |
|---------------------|--------|------------------------------|-----------------------------------------------------------------------------------------------|
| `POLYFILE_DATA_DIR` | `path` | `<cwd>/local`                | Root for the SQLite database, static files, media, and directory archives.                    |
| `POLYFILE_ENV_FILE` | `path` | `<cwd>/.env`                 | Path to the `.env` file loaded at startup.                                                    |
| `STATIC_ROOT`       | `path` | `<POLYFILE_DATA_DIR>/static` | Destination for `collectstatic`. Serve this directory in production.                          |
| `MEDIA_ROOT`        | `path` | `<POLYFILE_DATA_DIR>/media`  | Default media root. User file storage uses the backends configured via `STORAGE_BACKENDS__*`. |

Runtime data must stay outside `site-packages`; otherwise package upgrades can overwrite it
and the package directory may be read-only. The default `<cwd>/local` keeps the working
directory clean; set `POLYFILE_DATA_DIR` to an absolute, persistent path in production.

## Storage backends

Backends are defined by a family of variables. Any `STORAGE_BACKENDS__*` variable switches
the whole configuration from the built-in default to the environment-driven one:

```env
STORAGE_BACKENDS__local__BACKEND=polyfile.contrib.backends.file_system_backend.backend.FileSystemBackend
STORAGE_BACKENDS__local__OPTIONS__location=/mnt/storage
STORAGE_BACKENDS__local__OPTIONS__upload_to=%Y/%m/%d/
```

| Variable                                     | Type  | Description                                                |
|----------------------------------------------|-------|------------------------------------------------------------|
| `STORAGE_BACKENDS__<key>__BACKEND`           | `str` | Dotted path of the backend class for key `<key>`.          |
| `STORAGE_BACKENDS__<key>__OPTIONS__<option>` | `str` | One option of that backend's constructor, e.g. `location`. |

Rules enforced at startup (`ImproperlyConfigured` otherwise):

- Only the two forms above are accepted; bare `STORAGE_BACKENDS=...` is rejected.
- Segment case is ignored — storage keys, field names and option names are normalized to lowercase (Windows uppercases every variable name), values keep their text.
- Every key must define a `BACKEND`.
- A restart is required after changing them; backends are not managed in the database or admin.

The parser lives in `polyfile.core.utils.read_storage_backends()`. See [Storage backends](../system_core/storage_backends.md) for the default configuration and what node-level `storage_key` means.

## Directory Archives

Directory downloads are built asynchronously into a ZIP archive. Archives are stored outside
the user-storage backends so they keep a separate lifecycle and access policy.

| Variable                        | Type   | Default                        | Description                                                                                             |
|---------------------------------|--------|--------------------------------|---------------------------------------------------------------------------------------------------------|
| `ARCHIVE_ROOT`                  | `path` | `<POLYFILE_DATA_DIR>/archives` | Local directory for built ZIP archives.                                                                 |
| `ARCHIVE_ACCEL_PREFIX`          | `str`  | empty (Django `FileResponse`)  | nginx `X-Accel-Redirect` prefix, for example `/_archives/`.                                             |
| `DIRECTORY_ARCHIVE_TTL`         | `str`  | `24h`                          | Hard lifetime of a ready archive (`30s`, `15m`, `24h`, `7d`).                                           |
| `DIRECTORY_ARCHIVE_MAX_FILES`   | `int`  | `10000`                        | Maximum number of files in one directory archive.                                                       |
| `DIRECTORY_ARCHIVE_MAX_SIZE`    | `str`  | `10GB`                         | Maximum total source size in one directory archive (`512MB`, `10GB`). Units are binary (`1KB` = 1024B). |
| `DIRECTORY_ARCHIVE_RETRY_AFTER` | `int`  | `2`                            | `Retry-After`/polling interval in seconds while an archive is being built.                              |

## Previews

Preview thumbnails are lazily generated and served from preview endpoints;
busy generations answer `423 Locked` with `Retry-After`. Generated files are
stored by the active `PreviewBackend` (local disk by default, S3-compatible
bucket optionally, or a custom class).

| Variable                                | Type   | Default                        | Description                                                                                                                                        |
|-----------------------------------------|--------|--------------------------------|----------------------------------------------------------------------------------------------------------------------------------------------------|
| `POLYFILE_PREVIEW_ENABLED`              | `bool` | `True`                         | Master switch for preview generation and endpoints.                                                                                                |
| `POLYFILE_PREVIEW_DIR`                  | `path` | `<POLYFILE_DATA_DIR>/previews` | Local cache directory for the `local` backend (and host-local lock slots/temp files; never a user storage backend).                                |
| `POLYFILE_PREVIEW_BACKEND`              | `str`  | `local`                        | Active backend: `local`, `s3`, or a dotted path to a custom `PreviewBackend` subclass.                                                             |
| `POLYFILE_PREVIEW_TTL`                  | `str`  | `10d`                          | Previews unused for longer than this are removed by `purge_expired_previews`.                                                                      |
| `POLYFILE_PREVIEW_CACHE_MAX_BYTES`      | `str`  | `0`                            | Total cache cap in binary units (`1GB`); `0` disables eviction.                                                                                    |
| `POLYFILE_PREVIEW_MAX_CONCURRENT`       | `int`  | `10`                           | Maximum simultaneous preview generations per host; extra requests get `423` instead of starting another ffmpeg/Pillow job. `0` disables the limit. |
| `POLYFILE_PREVIEW_VIDEO_ENABLED`        | `bool` | `False`                        | Enable video thumbnails (requires `ffmpeg` in `PATH`).                                                                                             |
| `POLYFILE_PREVIEW_VIDEO_FFMPEG_PATH`    | `str`  | `ffmpeg`                       | Name or path of the ffmpeg binary used for video thumbnails.                                                                                       |
| `POLYFILE_PREVIEW_S3_BUCKET`            | `str`  | empty                          | Required for the built-in `s3` backend (`polyfile[s3]` extra).                                                                                     |
| `POLYFILE_PREVIEW_S3_PREFIX`            | `str`  | `previews/`                    | Key prefix inside the bucket (`<prefix><variant>/<content_key>.webp`).                                                                             |
| `POLYFILE_PREVIEW_S3_REGION`            | `str`  | empty                          | Region; empty uses the boto3 default chain.                                                                                                        |
| `POLYFILE_PREVIEW_S3_ENDPOINT_URL`      | `str`  | empty                          | Custom S3 endpoint (MinIO, Ceph RGW, etc.); empty uses AWS.                                                                                        |
| `POLYFILE_PREVIEW_S3_ACCESS_KEY_ID`     | `str`  | empty                          | Static access key; empty uses the boto3 default chain (env/IAM profile).                                                                           |
| `POLYFILE_PREVIEW_S3_SECRET_ACCESS_KEY` | `str`  | empty                          | Static secret key paired with `POLYFILE_PREVIEW_S3_ACCESS_KEY_ID`.                                                                                 |
| `POLYFILE_PREVIEW_S3_ADDRESSING_STYLE`  | `str`  | `auto`                         | `auto`, `path` (usually needed for MinIO), or `virtual`.                                                                                           |
| `POLYFILE_PREVIEW_S3_REDIRECT`          | `bool` | `False`                        | `False` streams bytes through Django; `True` answers with a presigned GET redirect.                                                                |
| `POLYFILE_PREVIEW_S3_URL_TTL`           | `str`  | `1h`                           | Lifetime of presigned GET URLs when `POLYFILE_PREVIEW_S3_REDIRECT=true`.                                                                           |

## Trash

| Variable                  | Type  | Default | Description                                                                                          |
|---------------------------|-------|---------|------------------------------------------------------------------------------------------------------|
| `POLYFILE_TRASH_TTL_DAYS` | `int` | `30`    | How many days a trash entry is kept before it is purged. `0` or negative disables automatic purging. |

## Sharing (personal grants)

User-to-user sharing of folders. Personal access grants never expire: access
lives while the grant exists and disappears when it is revoked, declined or
left. (Time-limited links are a separate feature: public `SharedNode` links
have their own expiration.)

| Variable                                     | Type   | Default | Description                                                                        |
|----------------------------------------------|--------|---------|------------------------------------------------------------------------------------|
| `POLYFILE_SHARING_DISABLED`                  | `bool` | `False` | When `True` the sharing section is hidden and the sharing API answers `404`.       |
| `POLYFILE_SHARING_MAX_PENDING_PER_DAY`       | `int`  | `5`     | Maximum new sharing offers one user may send per day.                              |
| `POLYFILE_SHARING_MAX_PENDING_PER_PAIR`      | `int`  | `3`     | Maximum pending offers from one sender to one recipient.                           |
| `POLYFILE_SHARING_MAX_PENDING_PER_RECIPIENT` | `int`  | `10`    | Maximum pending offers a recipient can have in total.                              |
| `POLYFILE_SHARING_OFFER_TTL_DAYS`            | `int`  | `30`    | Pending offers older than this are considered expired without a background worker. |

## Quotas

Per-user quota policies (storage bytes, node count, per-file size, active public
links, concurrent upload sessions) are **disabled by default** so a release never
changes behavior by itself. Policies, groups and per-user overrides are managed in
the Django admin; see [Configuration for deployment](configuration_for_deployment.md#quotas).

| Variable                              | Type   | Default | Description                                                                                                                                         |
|---------------------------------------|--------|---------|-----------------------------------------------------------------------------------------------------------------------------------------------------|
| `POLYFILE_QUOTA_ENABLED`              | `bool` | `False` | Master switch for quota enforcement. When `False`, all checks are skipped and no usage rows are written.                                            |
| `POLYFILE_QUOTA_UPLOAD_SESSION_TTL`   | `str`  | `1h`    | How long an unfinished upload session counts towards the concurrent-upload limit (`30s`, `1h`). Stale sessions are purged by `purge_stale_uploads`. |
| `POLYFILE_QUOTA_RECONCILE_BATCH_SIZE` | `int`  | `500`   | Users per batch in the `recalculate_quota_usage` reconciliation command.                                                                            |

## Debug Toolbar

| Variable                | Type   | Default                                      | Description                                                                                                                   |
|-------------------------|--------|----------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------|
| `DEBUG_TOOLBAR_ENABLED` | `bool` | `DEBUG` and `django-debug-toolbar` installed | Enables Django Debug Toolbar. When enabled, adds `debug_toolbar` to `INSTALLED_APPS` and inserts middleware at the beginning. |
| `INTERNAL_IPS`          | `list` | `['127.0.0.1']`                              | Internal IPs used by Django Debug Toolbar.                                                                                    |

The wheel does not depend on `django-debug-toolbar`, so `DEBUG_TOOLBAR_ENABLED=True` in an
installed package requires installing the development dependency explicitly.

## Webpack / Frontend Assets

| Variable             | Type         | Default                                                                                                                     | Description                                                                             |
|----------------------|--------------|-----------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------|
| `WEBPACK_STATS_FILE` | `str` (path) | `webpack-dev-stats.json` in the project root when `DEBUG=True` and the file exists, otherwise `polyfile/webpack-stats.json` | Path to the `webpack-bundle-tracker` stats file used by `django-webpack-loader`.        |
| `WEBPACK_ASSETS_DIR` | `str` (path) | `web_dev_assets/` in the project root when `DEBUG=True` and the directory exists, otherwise `polyfile/web_assets/`          | Directory containing built frontend assets. Added to `STATICFILES_DIRS` when it exists. |

## Brute-force protection (django-axes)

| Variable                            | Type   | Default                            | Description                                                                                                       |
|-------------------------------------|--------|------------------------------------|-------------------------------------------------------------------------------------------------------------------|
| `AXES_ENABLED`                      | `bool` | `True`                             | Enable/disable django-axes entirely. Disabled by default in E2E settings.                                         |
| `AXES_FAILURE_LIMIT`                | `int`  | `5`                                | Number of failed login/API-key attempts before lockout.                                                           |
| `AXES_COOLOFF_TIME`                 | `str`  | `10m`                              | How long a source stays locked (`30s`, `10m`, `1h`). Uses `parse_duration`.                                       |
| `AXES_RESET_ON_SUCCESS`             | `bool` | `True`                             | Reset failed attempts after a successful login.                                                                   |
| `AXES_HTTP_RESPONSE_CODE`           | `int`  | `429`                              | HTTP status returned on lockout.                                                                                  |
| `AXES_BEHIND_PROXY`                 | `bool` | `False`                            | When `True`, resolve client IP from `HTTP_X_FORWARDED_FOR` instead of `REMOTE_ADDR`.                              |
| `AXES_IPWARE_META_PRECEDENCE_ORDER` | `list` | `HTTP_X_FORWARDED_FOR,REMOTE_ADDR` | Header search order when `AXES_BEHIND_PROXY=True`.                                                                |
| `AXES_IPWARE_PROXY_COUNT`           | `int`  | `1`                                | Number of trusted proxies in front of the application.                                                            |
| `AXES_IPWARE_PROXY_TRUSTED_IPS`     | `list` | empty                              | Trusted proxy IP addresses, comma-separated. **Required** when `AXES_BEHIND_PROXY=True`; startup fails otherwise. |

## Public share

| Variable                               | Type       | Default | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
|----------------------------------------|------------|---------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `POLYFILE_SHARE_RATE_LIMIT_PER_MINUTE` | `int`      | `60`    | Anonymous GET/HEAD requests to `/s/*` and `/api/shares/detail/` allowed per client IP per minute; image previews (`/s/preview/`) and archive status polling bypass the count (cheap, cached surfaces). `0` disables throttling. Counters live in Django's cache — for multi-worker deployments point `CACHES` at a shared store (e.g. Redis) so limits are global.                                                                                                                                                                                                                                                |
| `POLYFILE_SHARE_TOKEN_TTL`             | `duration` | `1h`    | Lifetime of signed public-share URLs (download, preview, archive). Parsed with the same duration format as other `POLYFILE_*` values (`1h`, `24h`, `30m`). The file viewer retries once with a fresh URL when a signed link expires mid-session, so a longer TTL is only needed for very long streams or viewers left open for hours. Share revocation and node membership are re-checked on every request regardless of this value — a longer TTL widens the validity window of a captured link only while the share is active. For dev/minimal configurations `24h` avoids links expiring under an open viewer. |

## Notes

- Booleans are passed as `True`, `true`, `1`, `yes`.
- Lists are comma-separated (e.g., `127.0.0.1,localhost`).
- Database examples:
  - SQLite: `sqlite:///db.sqlite3` or `sqlite:////absolute/path/to/db.sqlite3`
  - PostgreSQL: `postgres://user:password@host:5432/dbname` (or `postgresql://...`)
  - MySQL/MariaDB: `mysql://user:password@host:3306/dbname`
- See [Configuration for deployment](configuration_for_deployment.md) for a production
  example.
