import importlib.util
import logging
import os
import sys
from pathlib import Path

from django.core.exceptions import ImproperlyConfigured
from django.urls import reverse_lazy
from environ import environ

from polyfile.core.utils import parse_duration, parse_size, read_storage_backends

# Build paths inside the project like this: BASE_DIR / 'subdir'.
BASE_DIR = Path(__file__).resolve().parent.parent
ROOT_DIR = BASE_DIR.parent

env = environ.Env(
    DEBUG=(bool, 'runserver' in sys.argv),
    ALLOWED_HOSTS=(list, ['localhost', '127.0.0.1']),
    INTERNAL_IPS=(list, ['127.0.0.1']),
)

ENV_FILE = Path(os.environ.get("POLYFILE_ENV_FILE", Path.cwd() / ".env")).expanduser()
# utf-8-sig: editors on Windows happily write a BOM, and a plain utf-8 read
# would then silently drop the first line (django-environ logs "Invalid line").
environ.Env.read_env(ENV_FILE, encoding="utf-8-sig")

# Runtime data (database, collected static, media, archives) must not live inside
# the package: a wheel is installed into site-packages, which may be read-only and
# is replaced on upgrade. Keep the current working directory clean by defaulting
# to ./local; the source repository ignores that directory.
DATA_DIR = Path(
    env.str("POLYFILE_DATA_DIR", str(Path.cwd() / "local")),
).expanduser().resolve()
DATA_DIR.mkdir(parents=True, exist_ok=True)

# MkDocs output is built into the package and shipped with distributions.
DOCS_DIR = BASE_DIR / "docs"

# SECURITY WARNING: keep the secret key used in production secret!
SECRET_KEY = env.str('SECRET_KEY', 'django-insecure-o_d=g9_#sofs^h8p34x5!$$gkdlqtk_2@-#0kw%gx2off@13&!')
# Separate pepper for API-key hashes. Defaults to SECRET_KEY for a zero-config
# setup; set it explicitly in production to allow rotating API keys separately.
API_KEY_HASH_KEY = env.str('API_KEY_HASH_KEY', SECRET_KEY)

# SECURITY WARNING: don't run with debug turned on in production!
DEBUG = env.bool('DEBUG')
TESTING = "test" in sys.argv
ALLOWED_HOSTS = env.list('ALLOWED_HOSTS')

if SECRET_KEY.startswith('django-insecure') and not (DEBUG or TESTING):
    # A public fallback key must never reach a non-debug deployment:
    # predictable session signing keys allow cookie forgery.
    raise ImproperlyConfigured(
        "SECRET_KEY is required when DEBUG=False; set it via the SECRET_KEY "
        "environment variable or .env (see docs/operations/configuration_for_deployment.md)."
    )

if TESTING:
    # Keep django-axes warning logs from cluttering the test output.
    _axes_test_logger = logging.getLogger("axes")
    _axes_test_logger.setLevel(logging.ERROR)
    # Use a fast password hasher in tests. PBKDF2 is intentionally slow for
    # production security; it dominates setUp time when UserFactory creates
    # many users per test run.
    PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]

LOGIN_URL = reverse_lazy('accounts-login')
LOGIN_REDIRECT_URL = LOGIN_URL

# Lax blocks cross-site POST/fetch (the classic CSRF vector) while keeping
# top-level navigations from external sources working. Set explicitly instead
# of relying on undocumented browser defaults.
SESSION_COOKIE_SAMESITE = "Lax"

# Secure cookies are only sent over HTTPS; browsers reject them on plain HTTP.
# The default follows DEBUG (production gets them, dev/test runs do not).
# Override for unusual topologies such as a plain-HTTP intranet behind a proxy.
SESSION_COOKIE_SECURE = env.bool("SESSION_COOKIE_SECURE", not DEBUG)
CSRF_COOKIE_SECURE = env.bool("CSRF_COOKIE_SECURE", not DEBUG)

# django-axes brute-force protection
# https://django-axes.readthedocs.io/
AXES_ENABLED = env.bool("AXES_ENABLED", True)
AXES_FAILURE_LIMIT = env.int("AXES_FAILURE_LIMIT", 5)
AXES_COOLOFF_TIME = parse_duration(env.str("AXES_COOLOFF_TIME", "10m"))
AXES_RESET_ON_SUCCESS = env.bool("AXES_RESET_ON_SUCCESS", True)
AXES_LOCKOUT_PARAMETERS = [["ip_address", "username"]]
AXES_HTTP_RESPONSE_CODE = env.int("AXES_HTTP_RESPONSE_CODE", 429)
AXES_LOCKOUT_TEMPLATE = "accounts/locked_out.html"

AXES_BEHIND_PROXY = env.bool("AXES_BEHIND_PROXY", False)
if AXES_BEHIND_PROXY:
    AXES_IPWARE_META_PRECEDENCE_ORDER = env.list(
        "AXES_IPWARE_META_PRECEDENCE_ORDER",
        default=["HTTP_X_FORWARDED_FOR", "REMOTE_ADDR"],
    )
    AXES_IPWARE_PROXY_COUNT = env.int("AXES_IPWARE_PROXY_COUNT", 1)
    AXES_IPWARE_PROXY_TRUSTED_IPS = env.list(
        "AXES_IPWARE_PROXY_TRUSTED_IPS",
        default=[],
    )
    # An empty trust list behind a proxy is not "no proxy config" for ipware: it
    # then trusts any attacker-supplied X-Forwarded-For value and defeats per-IP
    # login lockouts. Fail fast instead of degrading silently.
    if not AXES_IPWARE_PROXY_TRUSTED_IPS:
        raise ImproperlyConfigured(
            "AXES_BEHIND_PROXY=true requires AXES_IPWARE_PROXY_TRUSTED_IPS to list the proxy "
            "addresses in front of the application (comma-separated; IP, CIDR or prefix pattern "
            "accepted), e.g. '127.0.0.1,10.0.0.0/8'."
        )
else:
    AXES_IPWARE_META_PRECEDENCE_ORDER = ["REMOTE_ADDR"]

# Trash (recycle bin): entries are purged automatically after this many days.
# 0 or a negative value disables automatic purging.
POLYFILE_TRASH_TTL_DAYS = env.int("POLYFILE_TRASH_TTL_DAYS", 30)

# Sharing: feature switch. When True the sharing section is hidden and the
# sharing API answers 404.
POLYFILE_SHARING_DISABLED = env.bool("POLYFILE_SHARING_DISABLED", False)

# Sharing: offer limits (server policy, not a user setting).
POLYFILE_SHARING_MAX_PENDING_PER_DAY = env.int(
    "POLYFILE_SHARING_MAX_PENDING_PER_DAY", 5,
)
POLYFILE_SHARING_MAX_PENDING_PER_PAIR = env.int(
    "POLYFILE_SHARING_MAX_PENDING_PER_PAIR", 3,
)
POLYFILE_SHARING_MAX_PENDING_PER_RECIPIENT = env.int(
    "POLYFILE_SHARING_MAX_PENDING_PER_RECIPIENT", 10,
)
# Offers older than this are considered expired without a background worker.
POLYFILE_SHARING_OFFER_TTL_DAYS = env.int(
    "POLYFILE_SHARING_OFFER_TTL_DAYS", 30,
)

# Public share throttling: anonymous GET/HEAD requests to /s/* and
# /api/shares/detail/ per client IP per minute. 0 disables the limit.
POLYFILE_SHARE_RATE_LIMIT_PER_MINUTE = env.int(
    "POLYFILE_SHARE_RATE_LIMIT_PER_MINUTE", 60,
)
# Lifetime of signed public-share URLs (download, preview, archive).
# Dev/minimal configurations may use "24h" so links survive long viewer
# sessions; revocation is still re-checked on every request.
POLYFILE_SHARE_TOKEN_TTL = parse_duration(env.str("POLYFILE_SHARE_TOKEN_TTL", "1h"))

# Application definition
INSTALLED_APPS = [
    # Custom admin site: adds a "Server status" entry to the app sidebar and
    # index. Swapping ``admin.site`` directly doesn't work — it's a lazy proxy
    # that reads this config, so the entry itself is replaced instead.
    'polyfile.apps.monitoring.sites.StatusAdminConfig',
    'django.contrib.auth',
    'axes',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',

    'webpack_loader',

    'polyfile.core',
    'polyfile.apps.accounts',
    'polyfile.apps.storage',
    'polyfile.apps.share',
    'polyfile.apps.quota',
    'polyfile.apps.monitoring',
    'polyfile.contrib.backends',
]


TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [BASE_DIR / 'core' / 'templates'],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'polyfile.core.context_processors.settings_context',
                'django.template.context_processors.request',
                'django.template.context_processors.debug',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]
MIDDLEWARE = [
    'django.middleware.security.SecurityMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    # Must run before CsrfViewMiddleware: header-authenticated (API key) clients cannot carry a session CSRF token.
    'polyfile.apps.accounts.auth.ApiKeyCsrfExemptionMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'polyfile.apps.accounts.auth.ApiKeyAuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
    # Rate-limit anonymous public-share requests (/s/..., /api/shares/detail/...).
    'polyfile.apps.share.middleware.ShareRateLimitMiddleware',
    'axes.middleware.AxesMiddleware',
]

AUTH_USER_MODEL = 'accounts.User'
AUTHENTICATION_BACKENDS = [
    "axes.backends.AxesBackend",
    "django.contrib.auth.backends.ModelBackend",
]
ROOT_URLCONF = 'polyfile.core.urls'
WSGI_APPLICATION = 'polyfile.core.wsgi.application'

# Database
# https://docs.djangoproject.com/en/5.2/ref/settings/#databases

# Mirrors the recommended SQLite setup in
# docs/docs/operations/configuration_for_deployment.md. WAL plus a 20s lock
# timeout keeps the workers and the web process from failing with
# "database is locked" on a small installation. Override the whole URL with
# DATABASE_URL (for PostgreSQL or a different SQLite location).
SQLITE_DEFAULT_URL = (
    f"sqlite:///{DATA_DIR / 'db.sqlite3'}"
    "?timeout=20&transaction_mode=IMMEDIATE&CONN_MAX_AGE=60&CONN_HEALTH_CHECKS=True"
    "&init_command=PRAGMA%20journal_mode%3DWAL"
    "%3BPRAGMA%20busy_timeout%3D20000"
    "%3BPRAGMA%20synchronous%3DNORMAL"
    "%3BPRAGMA%20cache_size%3D-64000"
    "%3BPRAGMA%20temp_store%3DMEMORY"
    "%3BPRAGMA%20mmap_size%3D268435456"
    "%3BPRAGMA%20wal_autocheckpoint%3D1000"
)

DATABASES = {
    "default": env.db_url("DATABASE_URL", default=SQLITE_DEFAULT_URL)
}


# Webpack loader
# Prefer development assets only when they exist; otherwise fall back to the production
# bundle shipped with the package. This works both in a source checkout and in a wheel.
DEV_WEBPACK_STATS_FILE = ROOT_DIR / 'webpack-dev-stats.json'
DEV_WEBPACK_ASSETS_DIR = ROOT_DIR / 'web_dev_assets'
PROD_WEBPACK_STATS_FILE = BASE_DIR / 'webpack-stats.json'
PROD_WEBPACK_ASSETS_DIR = BASE_DIR / 'web_assets'

DEFAULT_WEBPACK_STATS_FILE = (
    DEV_WEBPACK_STATS_FILE
    if DEBUG and DEV_WEBPACK_STATS_FILE.exists()
    else PROD_WEBPACK_STATS_FILE
)
DEFAULT_WEBPACK_ASSETS_DIR = (
    DEV_WEBPACK_ASSETS_DIR
    if DEBUG and DEV_WEBPACK_ASSETS_DIR.exists()
    else PROD_WEBPACK_ASSETS_DIR
)

WEBPACK_LOADER = {
    'DEFAULT': {
        'BUNDLE_DIR_NAME': 'bundles/',
        'STATS_FILE': env.str(
            'WEBPACK_STATS_FILE',
            str(DEFAULT_WEBPACK_STATS_FILE),
        ),
        'POLL_INTERVAL': 0.3,
        'IGNORE': [r'.+\.hot-update.js', r'.+\.map'],
        'TIMEOUT': 30,
    }
}
WEBPACK_ASSETS_DIR = env.str(
    'WEBPACK_ASSETS_DIR',
    str(DEFAULT_WEBPACK_ASSETS_DIR),
)


# Password validation
# https://docs.djangoproject.com/en/5.2/ref/settings/#auth-password-validators

AUTH_PASSWORD_VALIDATORS = [
    {
        'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator',
    },
]

# Internationalization
# https://docs.djangoproject.com/en/5.2/topics/i18n/

LANGUAGE_CODE = 'en-us'
TIME_ZONE = 'UTC'
USE_I18N = True
USE_TZ = True


# Static files (CSS, JavaScript, Images)
# https://docs.djangoproject.com/en/5.2/howto/static-files/

STATIC_URL = 'static/'
STATIC_ROOT = Path(env.str('STATIC_ROOT', str(DATA_DIR / 'static')))

# Media files
MEDIA_URL = 'media/'
MEDIA_ROOT = Path(env.str('MEDIA_ROOT', str(DATA_DIR / 'media')))
STORAGES = {
    "staticfiles": {
        "BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage",
    },
    "default": {
        "BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage",
    },
}

# Where user files physically live. Each FsNode stores the key of the backend it
# was created on (``FsNode.storage_key``), so keys are identities: renaming or
# removing one orphans the rows and objects that point at it. Keys are also
# accepted as choices for ``User.storage_key`` (the default for new nodes).
#
# Override from the environment, one line per value:
#   STORAGE_BACKENDS__local__BACKEND=...
#   STORAGE_BACKENDS__local__OPTIONS__location=/mnt/storage
#   STORAGE_BACKENDS__local__OPTIONS__upload_to=%Y/%m/%d/
# When at least one such variable is set, the whole dict comes from the
# environment and this default is ignored.
DEFAULT_STORAGE_BACKENDS = {
    "local": {
        "BACKEND": "polyfile.contrib.backends.file_system_backend.backend.FileSystemBackend",
        "OPTIONS": {
            "location": str(DATA_DIR / "storage"),
            "upload_to": "%Y/%m/%d/",
        },
    },
}
try:
    STORAGE_BACKENDS = read_storage_backends(os.environ) or DEFAULT_STORAGE_BACKENDS
except ValueError as exc:
    raise ImproperlyConfigured(f"STORAGE_BACKENDS: {exc}") from exc
STATICFILES_DIRS = tuple(
    path for path in (WEBPACK_ASSETS_DIR,) if Path(path).exists()
)

# Directory archives
ARCHIVE_ROOT = Path(env.str('ARCHIVE_ROOT', str(DATA_DIR / 'archives'))).expanduser()
# Fail fast at startup if the archive directory cannot be created. Individual
# archive keys still create their own subdirectories lazily in the backend.
ARCHIVE_ROOT.mkdir(parents=True, exist_ok=True)
ARCHIVE_ACCEL_PREFIX = env.str('ARCHIVE_ACCEL_PREFIX', '')
DIRECTORY_ARCHIVE_MAX_FILES = env.int('DIRECTORY_ARCHIVE_MAX_FILES', 10_000)
DIRECTORY_ARCHIVE_MAX_SIZE = parse_size(
    env.str('DIRECTORY_ARCHIVE_MAX_SIZE', '10GB'),
)
DIRECTORY_ARCHIVE_TTL = parse_duration(
    env.str('DIRECTORY_ARCHIVE_TTL', '24h'),
)
DIRECTORY_ARCHIVE_RETRY_AFTER = env.int('DIRECTORY_ARCHIVE_RETRY_AFTER', 2)

# Previews / thumbnails
# Previews are derived, ephemeral data: they live in a local cache directory
# (never in user FsStorage backends) keyed by content fingerprint, and are
# cleaned by the ``purge_expired_previews`` management command.
POLYFILE_PREVIEW_ENABLED = env.bool('POLYFILE_PREVIEW_ENABLED', True)
POLYFILE_PREVIEW_DIR = Path(env.str('POLYFILE_PREVIEW_DIR', str(DATA_DIR / 'previews')))
# Active preview storage: built-in alias (``local``, ``s3``) or a dotted path
# to a ``PreviewBackend`` subclass.
POLYFILE_PREVIEW_BACKEND = env.str('POLYFILE_PREVIEW_BACKEND', 'local')
# Built-in S3 backend (boto3, optional ``polyfile[s3]`` extra). Used only when
# ``POLYFILE_PREVIEW_BACKEND=s3``; old entries with ``backend="local"`` still
# purge through the built-in local backend.
POLYFILE_PREVIEW_S3_BUCKET = env.str('POLYFILE_PREVIEW_S3_BUCKET', '')
POLYFILE_PREVIEW_S3_PREFIX = env.str('POLYFILE_PREVIEW_S3_PREFIX', 'previews/')
POLYFILE_PREVIEW_S3_REGION = env.str('POLYFILE_PREVIEW_S3_REGION', '')
POLYFILE_PREVIEW_S3_ENDPOINT_URL = env.str('POLYFILE_PREVIEW_S3_ENDPOINT_URL', '')
POLYFILE_PREVIEW_S3_ACCESS_KEY_ID = env.str('POLYFILE_PREVIEW_S3_ACCESS_KEY_ID', '')
POLYFILE_PREVIEW_S3_SECRET_ACCESS_KEY = env.str('POLYFILE_PREVIEW_S3_SECRET_ACCESS_KEY', '')
POLYFILE_PREVIEW_S3_ADDRESSING_STYLE = env.str('POLYFILE_PREVIEW_S3_ADDRESSING_STYLE', 'auto')
POLYFILE_PREVIEW_S3_REDIRECT = env.bool('POLYFILE_PREVIEW_S3_REDIRECT', False)
POLYFILE_PREVIEW_S3_URL_TTL = parse_duration(env.str('POLYFILE_PREVIEW_S3_URL_TTL', '1h'))
# Entries not used for longer than the TTL are deleted by the purge command.
POLYFILE_PREVIEW_TTL = parse_duration(env.str('POLYFILE_PREVIEW_TTL', '10d'))
# Total cache cap in bytes (binary units, e.g. "1GB"); 0 disables the cap.
POLYFILE_PREVIEW_CACHE_MAX_BYTES = parse_size(env.str('POLYFILE_PREVIEW_CACHE_MAX_BYTES', '0'))
# Maximum simultaneous preview generations per host; 0 disables the limit.
POLYFILE_PREVIEW_MAX_CONCURRENT = env.int('POLYFILE_PREVIEW_MAX_CONCURRENT', 10)
# Video previews require an ffmpeg binary; disabled by default.
POLYFILE_PREVIEW_VIDEO_ENABLED = env.bool('POLYFILE_PREVIEW_VIDEO_ENABLED', False)
POLYFILE_PREVIEW_VIDEO_FFMPEG_PATH = env.str('POLYFILE_PREVIEW_VIDEO_FFMPEG_PATH', 'ffmpeg')

# User/group quotas. Disabled by default so a release does not change behavior.
POLYFILE_QUOTA_ENABLED = env.bool('POLYFILE_QUOTA_ENABLED', False)
# TTL of an unfinished upload session; stale sessions stop counting towards
# the concurrent upload limit and are cleaned by ``purge_stale_uploads``.
POLYFILE_QUOTA_UPLOAD_SESSION_TTL = parse_duration(
    env.str('POLYFILE_QUOTA_UPLOAD_SESSION_TTL', '1h'),
)
# Reserved bytes are tracked on QuotaUsage (reserve_bytes/release_reserved_bytes)
# but enforcement relies on the atomic conditional UPDATE below; there is no
# separate reservation toggle (MVP decision in plans/quotas.md §7).
# Batch size for the ``recalculate_quota_usage`` reconciliation command.
POLYFILE_QUOTA_RECONCILE_BATCH_SIZE = env.int('POLYFILE_QUOTA_RECONCILE_BATCH_SIZE', 500)

# Default primary key field type
# https://docs.djangoproject.com/en/5.2/ref/settings/#default-auto-field

DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

# Debug toolbar
DEBUG_TOOLBAR_ENABLED = env.bool(
    'DEBUG_TOOLBAR_ENABLED',
    DEBUG and importlib.util.find_spec("debug_toolbar") is not None,
)
if DEBUG_TOOLBAR_ENABLED:
    INSTALLED_APPS.append('debug_toolbar')
    MIDDLEWARE.insert(0, 'debug_toolbar.middleware.DebugToolbarMiddleware')
    INTERNAL_IPS = [
        "127.0.0.1",
    ]
