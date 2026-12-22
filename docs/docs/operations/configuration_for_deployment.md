# Configuration for deployment

## Pre-deployment checklist

- [ ] Install from a built wheel (see [Building a distribution](packaging.md))
- [ ] Set `DEBUG=False`
- [ ] Generate and set a strong unique `SECRET_KEY`
- [ ] Configure `ALLOWED_HOSTS` for your domain(s)
- [ ] Use a production database (PostgreSQL recommended; SQLite is fine for small/simple deployments)
- [ ] Set `POLYFILE_DATA_DIR` to a writable, persistent location
- [ ] Build/install production frontend assets (they are included in the wheel)
- [ ] Run `polyfile collectstatic --noinput` and configure static files serving
- [ ] Enable gzip at the reverse proxy (see [Compression](#compression))
- [ ] Configure storage backends and media locations
- [ ] Run the deletion worker as a background service
- [ ] Run the archive worker as a background service (directory downloads)
- [ ] Set up HTTPS and secure cookies
- [ ] Review [Security](../system_core/security.md) requirements

## Environment variables

See [Environment variables](environment_variables.md) for all supported variables. At minimum for production:

```env
SECRET_KEY=<strong-random-key>
DEBUG=False
ALLOWED_HOSTS=yourdomain.com,www.yourdomain.com
POLYFILE_DATA_DIR=/var/lib/polyfile
```

`POLYFILE_DATA_DIR` holds the SQLite database (unless `DATABASE_URL` is set), collected
static files, media, and directory archives. It must be writable by the service user and
must survive package upgrades. The development default is `./local`; always set an
absolute path in production. See [Building a distribution](packaging.md#what-goes-where)
for the layout.

## Database

The project uses `django-environ` with `DATABASE_URL`, and the backend is chosen with that
single variable. SQLite (the default, at `<POLYFILE_DATA_DIR>/db.sqlite3`) works well for small
installations: up to about five concurrent users with light or intermittent write activity.
PostgreSQL is the better choice for larger deployments and active use — many concurrent users,
constant uploads, renames and deletions. SQLite allows only one writer at a time, so parallel
writes are serialized and, under sustained load, can surface as `database is locked` errors;
PostgreSQL does not have this restriction. The exact limit depends on the workload, so measure
before upgrading.

Both backends accept driver options through the query string of `DATABASE_URL`. Keys listed as
Django settings (`CONN_MAX_AGE`, `CONN_HEALTH_CHECKS`, etc.) are applied at the top level of the
`DATABASES` entry; every other key goes into `OPTIONS`.

### SQLite

Suitable for small teams (up to ~5 active users) and moderate load. Unlike PostgreSQL, it
needs no extra driver or server, which is why it is the default. Keep the database file on a
local disk: network shares and cloud-synced folders break SQLite's file locking.

Connection settings (the `CONN_*` entries are top-level settings, the rest are `OPTIONS`):

| Option               | Value         | Purpose                                                                                                                                                                                                                                               |
|----------------------|---------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `timeout`            | `20`          | Seconds `sqlite3` waits for a lock before failing with `database is locked`.                                                                                                                                                                          |
| `transaction_mode`   | `IMMEDIATE`   | Starts every `atomic()` block with `BEGIN IMMEDIATE`, taking the write lock up front. Without it, a transaction that reads first and writes later cannot wait for a busy writer — SQLite raises `database is locked` immediately, ignoring `timeout`. |
| `init_command`       | PRAGMAs below | Executed on every new connection.                                                                                                                                                                                                                     |
| `CONN_MAX_AGE`       | `60`          | Reuses connections instead of reconnecting on each request.                                                                                                                                                                                           |
| `CONN_HEALTH_CHECKS` | `True`        | Validates a reused connection before using it.                                                                                                                                                                                                        |

PRAGMAs (semicolon-separated in `init_command`):

| PRAGMA               | Value       | Purpose                                                                                            |
|----------------------|-------------|----------------------------------------------------------------------------------------------------|
| `journal_mode`       | `WAL`       | Readers do not block the writer and vice versa.                                                    |
| `busy_timeout`       | `20000`     | Lock wait window in milliseconds; keep it in sync with `timeout`.                                  |
| `synchronous`        | `NORMAL`    | Safe with WAL: fast commits, no corruption on power loss (only the last transactions may be lost). |
| `cache_size`         | `-64000`    | 64 MiB page cache (negative values are in KiB).                                                    |
| `temp_store`         | `MEMORY`    | Keeps temporary tables and indexes in RAM.                                                         |
| `mmap_size`          | `268435456` | 256 MiB of memory-mapped I/O.                                                                      |
| `wal_autocheckpoint` | `1000`      | Checkpoint roughly every 1000 WAL pages; raise it if checkpoints cause latency spikes.             |

A URL with all of the above (`init_command` must be percent-encoded: `;` is `%3B`, `=` is `%3D`,
spaces are `%20`):

```env
DATABASE_URL=sqlite:////var/lib/polyfile/db.sqlite3?timeout=20&transaction_mode=IMMEDIATE&CONN_MAX_AGE=60&CONN_HEALTH_CHECKS=True&init_command=PRAGMA%20journal_mode%3DWAL%3BPRAGMA%20busy_timeout%3D20000%3BPRAGMA%20synchronous%3DNORMAL%3BPRAGMA%20cache_size%3D-64000%3BPRAGMA%20temp_store%3DMEMORY%3BPRAGMA%20mmap_size%3D268435456%3BPRAGMA%20wal_autocheckpoint%3D1000
```

If the URL becomes hard to read, the essential part is `timeout` plus
`transaction_mode=IMMEDIATE`; the PRAGMAs are tuning and can be dropped or shortened to
`PRAGMA%20journal_mode%3DWAL%3BPRAGMA%20busy_timeout%3D20000%3BPRAGMA%20synchronous%3DNORMAL`.
Because SQLite serializes writes, extra application workers do not increase write throughput:
keep the process and thread count small.

### PostgreSQL

Recommended for large installations and active use: many concurrent users, continuous
uploads or background jobs. Install the driver extra into the application environment:

```bash
pip install "polyfile[postgres]"
```

Connection settings (the `CONN_*` entries are top-level settings, `OPTIONS[...]` are driver
options):

| Option                       | Value                        | Purpose                                                                                              |
|------------------------------|------------------------------|------------------------------------------------------------------------------------------------------|
| `CONN_MAX_AGE`               | `60`                         | Reuses connections and avoids a handshake on every request.                                          |
| `CONN_HEALTH_CHECKS`         | `True`                       | Validates a reused connection before using it.                                                       |
| `ATOMIC_REQUESTS`            | `False`                      | Keeps transactions scoped to the code that needs them.                                               |
| `OPTIONS["connect_timeout"]` | `5`                          | Fails fast when the database is unreachable.                                                         |
| `OPTIONS["sslmode"]`         | `require`                    | Encrypts the connection; use `verify-full` together with a CA certificate to also verify the server. |
| `OPTIONS["options"]`         | `-c statement_timeout=30000` | Optional server-side limit for long-running queries.                                                 |

Example with the most common settings:

```env
DATABASE_URL=postgres://polyfile:secret@db.internal:5432/polyfile?sslmode=require&connect_timeout=5&CONN_MAX_AGE=60&CONN_HEALTH_CHECKS=True
```

If the database is reached through PgBouncer in transaction-pooling mode, also set
`DISABLE_SERVER_SIDE_CURSORS=True` in the URL. Run migrations after switching the backend:

```bash
polyfile migrate
# or, in a source checkout:
uv run python manage.py migrate
```

## Backups

Back up two things: the **database** and the **storage roots** configured via
`STORAGE_BACKENDS` (see [Storage backends](../system_core/storage_backends.md)). Everything
else is derived and can be recreated: previews are regenerated on demand, archives are rebuilt
by the archive worker, `static/` comes from the package. Skip them — they are large and
worthless in a backup.

### What must be consistent

Object keys are immutable and file content is never overwritten in place: a replacement writes
a new key and queues the old one for deletion. So the only way the database and the files can
disagree is a **create or a physical delete during the backup window**. Creates only leave
orphan bytes, which are harmless. Physical deletes are the problem, and they happen in
exactly one place: the deletion worker.

The order that avoids the problem:

1. pause `run_deletion_worker` (trash, "empty trash" and permanent delete only enqueue work;
   pausing the worker stops bytes from disappearing);
2. snapshot the database;
3. snapshot the storage roots;
4. resume the worker.

Restore in the opposite order — **files first, then the database** — so the restored rows never
reference bytes that were not restored yet.

### SQLite

Never copy `db.sqlite3` with `cp`/`Copy-Item` while the app is running. With WAL enabled the
file alone is not the database: recent transactions live in `db.sqlite3-wal`, and a copy taken
during a write can be torn. Ask SQLite for a consistent snapshot instead:

```bash
sqlite3 /var/lib/polyfile/db.sqlite3 "VACUUM INTO '/backups/polyfile-$(date +%F).sqlite3'"
```

`VACUUM INTO` works while the application runs, takes a short read lock, and writes a single
clean file (it also compacts the copy). It needs free space roughly equal to the database on
the **destination** disk. Requires SQLite ≥ 3.27, which every supported system ships.
`.backup` and Python's `sqlite3.Connection.backup()` give the same guarantee.

A cron entry keeps it simple:

```cron
0 3 * * * sqlite3 /var/lib/polyfile/db.sqlite3 "VACUUM INTO '/backups/polyfile-$(date +\%F).sqlite3'"
```

### PostgreSQL

```bash
pg_dump --format=custom --file=/backups/polyfile-$(date +%F).dump "$DATABASE_URL"
```

Restore with `pg_restore --clean --if-exists`. Do not use `pg_dump` on a replica unless you
know its lag; dump the primary.

### What a restore looks like

1. restore the storage roots;
2. restore the database;
3. start the app, then `polyfile run_deletion_worker` and `polyfile run_archive_worker`.

Orphan bytes left by uploads during the backup window are invisible to the app and can be
removed later by comparing the storage roots against `FsNode`; they are harmless, not
corruption.

## Static files

- `STATIC_URL = 'static/'`
- `STATIC_ROOT` defaults to `<POLYFILE_DATA_DIR>/static`
- Run `polyfile collectstatic --noinput` after installation or upgrade
- Serve `STATIC_ROOT` via your web server (nginx/Apache) or a CDN

Do not use `site-packages` as `STATIC_ROOT` and do not run `collectstatic` into the
installed package.

## Compression

Response compression belongs to the reverse proxy (nginx), not to Django. The built-in
`GZipMiddleware` is deliberately not enabled: it would compress every response in the
Python worker, including streamed `FileResponse` downloads (videos, images, archives),
and nginx would pass the already-encoded response through instead of compressing it
itself.

Configure nginx to compress textual responses and to leave binary files untouched:

```nginx
gzip on;
gzip_comp_level 5;
gzip_min_length 256;
gzip_vary on;
gzip_proxied any;
gzip_types
    text/plain text/css text/xml
    text/javascript application/javascript
    application/json application/xml
    image/svg+xml;
```

`application/json` is not in nginx's default `gzip_types` (only `text/html` is), so
without it the API responses stay uncompressed. `gzip_vary on` keeps shared caches from
serving a gzipped body to a client that did not ask for it, and `gzip_proxied any` covers
deployments behind a CDN or another proxy. Do not add already-compressed types
(`application/zip`, `image/*`, `video/*`, `application/pdf`): nginx leaves them as is.

If the application is ever exposed without nginx (development `runserver`, internal
clients), responses are simply uncompressed. Enable `GZipMiddleware` only for such
setups: in production it moves the compression work from nginx into the Python workers,
and it also compresses streamed file downloads that gzip cannot shrink.

## Frontend assets

Production assets are included in the wheel. To rebuild them from a source checkout:

```bash
cd frontend
npm run build
```

This outputs to `polyfile/web_assets/bundles/` and writes
`polyfile/webpack-stats.json`. `django-webpack-loader` reads the stats file when
`DEBUG=False`; ensure `WEBPACK_STATS_FILE` points to it if you override the default (see
[Environment variables](environment_variables.md)).

Development builds (`npm run build_dev` / `npm run watch`) go to `web_dev_assets/` and are
used only when `DEBUG=True`.

## Storage

Backends are defined in the `STORAGE_BACKENDS` setting and can be overridden entirely from
`.env` (see [Storage backends](../system_core/storage_backends.md) for the variable syntax):

```env
STORAGE_BACKENDS__local__BACKEND=polyfile.contrib.backends.file_system_backend.backend.FileSystemBackend
STORAGE_BACKENDS__local__OPTIONS__location=/mnt/storage
STORAGE_BACKENDS__local__OPTIONS__upload_to=%Y/%m/%d/
```

As long as at least one `STORAGE_BACKENDS__*` variable exists, the whole configuration comes
from the environment and the built-in default (one `local` key rooted at
`POLYFILE_DATA_DIR/storage`) is ignored. A restart is required after changing them; there is
no admin form or database entity for backends anymore. Ensure directories/credentials are set
up correctly and have appropriate permissions before switching a deployment over.

Note that user files are stored under the `location` of their backend key, not in
`MEDIA_ROOT`. `POLYFILE_DATA_DIR` does not move existing storage roots automatically, so point
`local`'s `OPTIONS__location` at whatever path you already have data under before migrating a
production instance. Removing or renaming a configured key orphans the nodes and objects that
reference it — never change keys while data exists on them.

## Background worker

[Recursive deletion](../system_core/recursive_deletion_background_jobs.md) requires a running worker. It is a
separate process — `runserver` and the production application server do not start it:

```bash
polyfile run_deletion_worker
# or, in a source checkout:
uv run python manage.py run_deletion_worker
```

Run this as a managed process (systemd, supervisor, Docker, etc.). Without it, deletions are accepted but never
completed.

Directory archives are built by a second worker:

```bash
polyfile run_archive_worker
# or, in a source checkout:
uv run python manage.py run_archive_worker
```

The archive worker writes ZIPs under `ARCHIVE_ROOT` (default
`<POLYFILE_DATA_DIR>/archives`). For nginx delivery, expose that directory as an internal
location and set `ARCHIVE_ACCEL_PREFIX`:

```nginx
location /_archives/ {
    internal;
    alias /var/lib/polyfile/archives/;
}
```

```env
ARCHIVE_ACCEL_PREFIX=/_archives/
```

When `ARCHIVE_ACCEL_PREFIX` is empty, Django streams the ZIP with `FileResponse`; this is
convenient for development but does not support `Range` requests.

## Quotas

Per-user storage quotas are **opt-in**: they stay completely inactive until
`POLYFILE_QUOTA_ENABLED=True`. While disabled, no limits are enforced and no usage rows
are written, so enabling the flag later is the only behavior change.

Policies are resolved per user in this order (exactly one policy wins, never a sum):

1. a per-user override (Django admin, user page);
2. the policy of the user's quota group;
3. the policy flagged `is_default` in the admin;
4. no policy — unlimited.

Staff and superusers follow the same rules; grant them a different policy through a
group or an override if needed. Trash and retained scaffolding count towards the limits
until the deletion worker removes them physically, and an over-limit user is read-only
for growth but can always delete, restore-free purge and shrink files to get back under
the limit.

Rollout checklist:

1. Run migrations (`polyfile migrate`) — they add the quota tables but create no
   default policy, so nothing is limited yet.
2. Create policies, groups and overrides in the Django admin. Mark one policy as
   `is_default` when you want a catch-all limit.
3. Backfill the usage counters before enabling enforcement:

   ```bash
   polyfile recalculate_quota_usage --dry-run   # inspect the drift
   polyfile recalculate_quota_usage             # fix it
   ```

4. Set `POLYFILE_QUOTA_ENABLED=True` and restart. Background deletion commands
   release quota only for the rows they actually deleted, so overlapping workers
   cannot double-release slots; reconciliation stays a safety net, not the fix.
5. Schedule reconciliation to repair any drift left by crashed workers or manual DB
   edits (daily is enough for most installations):

   ```cron
   15 3 * * * cd /srv/polyfile && polyfile recalculate_quota_usage
   ```

Every quota rejection is audited as a single `INFO` record on the
`polyfile.apps.quota.audit` logger with the user id, dimension, limit, current usage
and requested amount, e.g.:

```text
quota rejection: user=42 dimension=bytes used=10730000000 limit=10737418240 requested=104857600
```

Route that logger to its own destination (or grep for `quota rejection:`) to alert on
denials; users already see the same numbers in the API error response and the upload
monitor.

## Security hardening

- Use HTTPS (`SECURE_SSL_REDIRECT`, HSTS)
- Set `SESSION_COOKIE_SECURE=True`, `CSRF_COOKIE_SECURE=True`
- Configure secure headers
- Keep dependencies updated
- Follow [Security](../system_core/security.md) guidelines

## Related docs

- [Installation & configuration](installation.md)
- [Building a distribution](packaging.md)
- [Environment variables](environment_variables.md)
- [Storage backends](../system_core/storage_backends.md)
- [Recursive deletion/background jobs](../system_core/recursive_deletion_background_jobs.md)
