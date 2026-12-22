# Security

## Goals

Polyfile must ensure users can only access and manipulate their own files, cannot escape storage boundaries, and that uploads/downloads/sharing are handled safely. Every new feature should be reviewed against these concerns.

## Core threats & mitigations

### Path traversal
- **Risk**: A malicious user could craft paths like `../../etc/passwd` to access files outside their allowed area.
- **Mitigations**: All path operations go through the storage/tree logic with user/ownership checks. Backends should treat paths as logical paths resolved within the configured storage root. [Storage backends](storage_backends.md) and [models](models_data_model.md) enforce tree boundaries. Use [PurePosixPath](storage_backends.md#path-handling) for normalization.

### Insecure Direct Object References (IDOR)
- **Risk**: Accessing/modifying other users' [FsNode](models_data_model.md#fsnode) objects by guessing IDs/paths.
- **Mitigations**: All [API](../operations/api_reference.md) operations require authentication and validate ownership/permissions before any backend action. `FsNode` is tied to `owner` and accessed through user-scoped logic. Never trust client-supplied IDs without authorization checks.

### Malicious filenames / input
- **Risk**: Reserved/control characters can break filesystems or be used for injection.
- **Mitigations**: Enforce filename restrictions (see [Constraints](#constraints)). Sanitize/validate filenames on upload/creation. Backends use Django's `validate_file_name` where appropriate.

### Upload/download abuse
- **Risk**: Large uploads, wrong content types, or direct access to storage paths.
- **Mitigations**: Uploads go through the controlled flow with [TempUpload](models_data_model.md#tempupload) tokens ([API reference](../operations/api_reference.md)). [FileSystemBackend](storage_backends.md#file-system-backend) uses `RawFileParser` to validate `Content-Type` (rejects multipart) and `Content-Length`. Downloads go through controlled views using backend `download_url()` rather than exposing raw paths.

### Sharing exposure
- **Risk**: Leaked share links or tampered tokens.
- **Mitigations**: [Signed tokens](sharing_signed_tokens.md) use HMAC-SHA256 with `settings.SECRET_KEY`, constant-time comparison (`hmac.compare_digest`), expiration, and support revocation. Truncated signatures for compact URLs but still verified properly.

### Public share abuse
- **Risk**: An unauthenticated attacker can enumerate share tokens via `/api/shares/detail/`, repeatedly rebuild expired archives on the owner's resources, or inflate `ShareDownload` rows.
- **Mitigations**: `ShareRateLimitMiddleware` throttles anonymous GET/HEAD requests to the public-share surface (`/s/*`, `/api/shares/detail/`) per client IP using a fixed window (default 60/min; disable with `POLYFILE_SHARE_RATE_LIMIT_PER_MINUTE=0`). Image previews and archive status polling bypass it: both are cheap, cacheable surfaces reachable only through valid signed URLs. Throttled browsers get a rendered HTML error page with a "Try again" link that re-requests the throttled URL; API clients keep receiving the JSON error body. Archive rebuilds are deduplicated while a job is active, and the rate limit caps retry loops after `FAILED`/`EXPIRED`. Download URLs carry HMAC-SHA256 signatures truncated to 16 hex chars (64 bits): online brute-forcing is impractical, and throttling covers that angle.

### Brute-force attacks
- **Risk**: Automated guessing of passwords against the login form or API keys against API endpoints.
- **Mitigations**: [django-axes](https://django-axes.readthedocs.io/) is integrated with the login form and API-key middleware. It locks out a source after a configurable number of failed attempts (default: 5 failures, 10-minute cooloff) based on IP + username for logins and IP for API keys. Behind a reverse proxy, set `AXES_IPWARE_PROXY_TRUSTED_IPS` to the trusted proxy addresses — startup fails with an explicit error when it is empty, so spoofed `X-Forwarded-For` values cannot slip past per-IP lockouts. See [Environment variables](../operations/environment_variables.md) for `AXES_*` settings.

## Constraints

These constraints are enforced to keep the system portable and safe:

- **Total path length < 260 characters** - Prevents issues on Windows/NTFS. Deep nesting may require restructuring; long URLs (~2000 bytes) should be monitored.
- **Filename length <= 255 characters** - Compatible with common filesystems (ext4, NTFS, etc.).
- **Forbidden characters**: `< > : " / \ | ? *` - These are reserved/illegal on many platforms (especially Windows). Block them via cross-platform validation.
- **Ownership validation required** - Every operation touching `FsNode` must confirm the user owns or is authorized for it.
- **Tree integrity** - Directories cannot contain files as parents in invalid ways; non-empty directories cannot be deleted directly (see [Recursive deletion](recursive_deletion_background_jobs.md)); files require file attachments.

## Security practices

- **Exception handling**: Never use bare `except Exception:`. Use specific exceptions like `PolyfileError`, `StorageBackendError`, or Django exceptions (`PermissionDenied`, `NotFoundError`) with clear, actionable messages.
- **Secrets**: Keep `SECRET_KEY` unique and secure in production. Never commit secrets.
- **Debug mode**: Set `DEBUG=False` in production, configure `ALLOWED_HOSTS` properly.
- **HTTPS**: Use HTTPS in production. Secure session/CSRF cookies are enabled by default when `DEBUG=False` (override via `SESSION_COOKIE_SECURE`/`CSRF_COOKIE_SECURE`); set HSTS at the web server or proxy.
- **Validation everywhere**: Validate on API boundaries, in models (`clean()`), and before backend operations.
- **Least privilege**: Backends only access files they are responsible for; jobs run with appropriate permissions.

## Related docs
- [Storage backends](storage_backends.md)
- [Sharing & signed tokens](sharing_signed_tokens.md)
- [Recursive deletion/background jobs](recursive_deletion_background_jobs.md)
- [API reference](../operations/api_reference.md)
- [Authentication & accounts](authentication_accounts.md)
