# Authentication & accounts

## User model

Polyfile uses a custom user model: `apps.accounts.models.User`, which extends Django's `AbstractUser`. It is configured via `AUTH_USER_MODEL = 'accounts.User'`.

Key aspects:

- **Storage placement**: `User.storage_key` names the [backend](storage_backends.md) the user's new nodes are written to. It defaults to the first configured key of `STORAGE_BACKENDS`. Changing it affects only files created afterwards — existing files keep their key.
- **Display name**: The `full_name` property returns a combined first/last name or falls back to username.
- **Ownership**: [FsNode](models_data_model.md#fsnode) objects are owned by users; all file operations must validate ownership ([Security](security.md)).

## Authentication flow

- **Login URL**: Configured as `reverse_lazy('accounts-login')` in settings.
- **Routes**: Account URLs are included from `apps.accounts.urls`. 
  Public auth forms are used (not the Django admin login for end users).
- **Logout**: Available via API endpoint `/api/v1/user/logout/` ([API reference](../operations/api_reference.md)).
- **Session-based auth**: Standard Django authentication is used; APIs assert 
  `request.user.is_authenticated`. The login form is protected by django-axes:
  after too many failed attempts the source is locked out with HTTP `429`.
- **API keys**: Non-session clients can send `Authorization: Bearer pf_...` or
  `X-API-Key: pf_...`. A valid key authenticates the request as its owner; an
  invalid, expired or revoked key returns `401` without falling back to a
  session. Repeated invalid API-key attempts from the same IP are tracked by
  django-axes and return `429` when the configured failure limit is exceeded.

## API keys

`ApiKey` stores only a short public `prefix` and an HMAC-SHA256 digest of the
full token. The plaintext token is returned exactly once when the key is
created. Create keys from a management command:

```bash
polyfile create_api_key --username alice --name nightly --expires-in 30d
```

Use `--json` for machine-readable output. Keys can be inspected and revoked in
the Django admin. Set `API_KEY_HASH_KEY` to a separate secret in production so
key hashes can be rotated independently of `SECRET_KEY`.

## Storage requirements for file operations

Node creation needs a usable storage key on the user:

- Every write ([mkdir](../operations/api_reference.md#create-directory), [touch/initiate upload](../operations/api_reference.md#initiate-file-upload)) goes through `resolve_storage_key(owner)`. An empty or unknown `User.storage_key` raises `InvalidUserStorageError` with an actionable message.
- This ensures files are created on a backend that exists in configuration rather than failing unpredictably deep inside a backend call.

## Administration

The Django admin (`/admin/`) allows administrators to manage users and [FsNode](models_data_model.md), [shares](sharing_signed_tokens.md), and related objects. Staff can also open `/admin/status/` for a read-only cluster health overview (job backlogs, checks framework, storage backends, brute-force signals). Backends themselves live in the `STORAGE_BACKENDS` setting (see [Storage backends](storage_backends.md)), not in the database or admin forms.

## Related docs
- [Models & data model](models_data_model.md)
- [Storage backends](storage_backends.md)
- [API reference](../operations/api_reference.md)
- [Security](security.md)
