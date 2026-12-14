# Next release

**Target:** `0.3.0`
**Status:** Unreleased

This is the working journal for the next version. Add every user-visible change here as it
merges. At release, rename this file to `<version>.md`, add the release date, finalize the
upgrade notes, and create a fresh `next.md` for the following version.

Remaining work for this release is tracked in the [Feature Matrix](../contributors/feature_matrix.md).

## Highlights

## Added

- "Copy to" destination picker: a selection from the user's own tree or a shared folder can be
  copied into any writable folder (own root or an editor share). Copies run one node at a time
  in the file-upload monitor, which shows per-item progress and lets failed items be retried;
  the copy charges the destination owner's quota and storage.

## Changed

- Downloading a file whose stored object is missing no longer answers with a server error:
  browser clients get a styled HTML error page, API clients a JSON `NotFound`. The public
  share download URL behaves the same.
- Storage backends are configured in the `STORAGE_BACKENDS` setting and can be overridden
  from `.env` (`STORAGE_BACKENDS__<key>__BACKEND`, `STORAGE_BACKENDS__<key>__OPTIONS__<option>`).
  The `FsStorage` model and its admin UI are gone: backends are no longer database rows, a
  restart is required after changes, and nodes reference backends by key (`FsNode.storage_key`)
  stamped at creation via `resolve_storage_key(owner)`. Existing installations migrate
  automatically: each former storage becomes a configuration key derived from its name. New
  users and new nodes default to the built-in `local` backend rooted at
  `POLYFILE_DATA_DIR/storage`. See [Storage backends](../system_core/storage_backends.md).

## Upgrade notes

No manual steps: Django migrations convert existing storages (including user assignments) into
configuration keys. If you ran custom backends through the old admin, add matching
`STORAGE_BACKENDS__*` lines to `.env` before anyone uploads a file — a node pointing at a key
missing from the configuration fails with an explicit backend-config error instead of writing
bytes nowhere. Keys are identities: do not rename or remove a configured key while data still
exists on it; drain those nodes first.
