# Plan update: Adding `cached_path` for FsNode

## Introduction

### Why we're doing this

Currently the file system is built on **UUID + parent_id**. Every request for children is computed recursively:

- Breadcrumbs: recursive CTE with JOIN on parent_id
- Search descendants: WHERE parent_id = X + recursion
- Move folder: recursive update of all descendants
- Locking: row-level locks on uuid

### Goals of this update

1. Accelerate reads (listings, breadcrumbs, search) - O(1) instead of O(depth)
2. Simplify breadcrumbs - string instead of array `{uuid, name}`
3. Accelerate validation of path constraints (path length < 255/260)
4. Accelerate `move` operation - O(1) without recursion
5. Optimize `get_fs_node_ancestors` - no recursive CTE needed

### Why only directories, not files?

- Directories are the bottleneck (breadcrumbs, search, move)
- Files don't change path (only the leaf name changes, which is updated in O(1))
- Files are read-only for path - only their parent's cached_path is needed

### Why not `path_depth` as the main method?

- `path_depth` is needed ONLY for O(1) validation of `MAX_PATH_LENGTH` (255/260)
- Without `path_depth`, every move must count depth - O(depth)
- If `path_depth` is missing, fallback to counting `cached_path` slashes
- This keeps the model simple and avoids extra writes during normal operations

---

## Phase 1: Model and Migrations

### 1.1 Update FsNode model

- Add `cached_path` field - **only for directories**
- Add `path_depth` field - for validation only

| Field | Type | Description |
|-------|------|-------------|
| `cached_path` | `CharField(max_length=510)` | Full POSIX path for directories. Format: `/parent_path/name/` |
| `path_depth` | `SmallIntegerField` | Depth of nesting (number of `/` to root). Used for `MAX_PATH_LENGTH` validation. |

### 1.2 Migrations

- `0001_add_cached_path.py` - adds `cached_path` and `path_depth` fields
- `0002_populate_cached_path.py` - seeds existing directories with paths

### 1.3 path_depth consideration

- `path_depth` is **only** for O(1) validation of `MAX_PATH_LENGTH` (255/260)
- Without it, every move must count depth - O(depth)
- If missing, fallback to counting `cached_path` slashes - still O(1)
- Keeps model simple and avoids extra writes during normal operations

---

## Phase 2: Seed `cached_path` for existing directories

### 2.1 Logic

- Take root directories (parent is null or root)
- For each, recursively descend into children
- Set `cached_path = parent.cached_path + parent.name + "/"`
- Apply `normalize_path()` (remove `///` to `/`)

- Process in batches (1000 directories per transaction)
- Don't touch files

### 2.2 path_depth validation

- Calculate `path_depth` from `len(cached_path.split('/')) - 2`
- O(1) validation against `MAX_PATH_LENGTH`
- `path_depth` is updated only on directory moves, not on file operations

---

## Phase 3: Implement core operations with `cached_path`

### 3.1 Create directory

- `POST /api/v1/fs-node/` with `parent_id` and `name`
- Set `cached_path = parent.cached_path + name + "/"`
- Validate `len(cached_path) <= MAX_PATH_LENGTH`
- Validate `path_depth` against `MAX_PATH_DEPTH`
- Validate case uniqueness (case-sensitive, like Linux)

### 3.2 Move directory

- `PATCH /api/v1/fs-node/<uuid>/` with `parent_id`
- Update `cached_path` for the directory and all descendants (subtree)
- `cached_path = new_parent.cached_path + name + "/"`
- O(depth) for the directory + O(subtree_size) for descendants
- This is faster than the previous recursive update of `parent_id` (only path update, no JOIN)
- Validate that new path doesn't exceed `MAX_PATH_LENGTH`

### 3.3 Rename directory

- `PATCH /api/v1/fs-node/<uuid>/` with `name`
- Update `cached_path` for the directory and all descendants
- `cached_path = parent.cached_path + new_name + "/"`
- Same as move, but parent doesn't change

### 3.4 File operations

- Files don't need `cached_path` - only read-only access to parent's path
- When creating a file, `parent.cached_path` is used for breadcrumbs
- File operations (upload, download, rename) only update leaf name

### 3.5 Trashed directories

- Trashed directories keep their `cached_path` unchanged
- When restoring, `cached_path` is restored to original value
- This avoids unnecessary path recomputation on restore

### 3.6 `move_to_trash` directory

- When trashing a directory, its `cached_path` doesn't change (it was trashed in place)
- But its `cached_path` doesn't change until it's restored or purged
- This is important: trash is a state, not a new location

### 3.7 `restore_fs_node` directory

- When restoring a directory, `cached_path` is restored to its pre-trash value
- If the destination path is occupied, the directory is renamed with `(N)` suffix
- `cached_path` is updated with the new name: `/new_parent/new_name/`

### 3.8 `purge_trash_entry` / `empty_trash` / `reap_trash_scaffolding`

- Trashed directories are deleted from DB - `cached_path` is not needed
- `reap_trash_scaffolding` deletes retained directories (with no trashed descendants)
- These are permanent deletes - no path restoration needed

---

## Phase 4: Remove `ancestors` from `FsNodeListResponseSchema`

### 4.1 Delete `FsNodeAncestorSchema`

- Remove field `ancestors = fields.Nested(FsNodeAncestorSchema(), many=True, dump_only=True)`
- Remove `FsNodeAncestorSchema` class
- Remove `get_fs_node_ancestors()` function

### 4.2 Update breadcrumbs in UI

- Breadcrumbs are now built from `cached_path` string
- Split `cached_path` by `/` and create breadcrumb items from each segment
- Each breadcrumb: `{name: segment, path: "/segment/..."}`
- Path is used for navigation: `/files/segment/...`

### 4.3 Update API endpoints

- `GET /api/v1/fs-node/?path=/foo/bar/` - returns list of children with `cached_path`
- Remove `GET /api/v1/fs-node/<uuid>/` for ancestor retrieval (not needed anymore)
- Remove `GET /api/v1/fs-node/` for single node (use `GET /api/v1/fs-node/<uuid>/` instead)

### 4.4 Impact

- Faster response times (no recursive CTE)
- Simpler code (no need for `get_fs_node_ancestors()`)
- Consistent breadcrumbs (always built from `cached_path`)

---

## Phase 5: Update serialization schemas

### 5.1 Add `cached_path` to `FsNodeListResponseSchema`

- Add `cached_path = fields.String(dump_only=True)` to the schema
- This will be populated by the serializer from the `FsNode.cached_path` field
- For files, `cached_path` will be the parent's cached_path + file name

### 5.2 Update `FsNodeCreateSchema`

- Add `parent_id = fields.UUID(required=True)` to the schema
- This is used to validate the parent directory exists and has a cached_path

### 5.3 Update `FsNodeMoveSchema`

- Add `parent_id = fields.UUID(required=True)` to the schema
- This is used to validate the new parent directory exists and has a cached_path

### 5.4 Update `FsNodeRenameSchema`

- Add `name = fields.String(required=True)` to the schema
- This is used to validate the new name doesn't conflict with existing siblings

### 5.5 Deprecate old schemas

- `FsNodeAncestorSchema` is no longer used
- `get_fs_node_ancestors()` function is no longer called
- These can be removed in a future cleanup migration

---

## Phase 6: Migrate frontend from `window.location.hash` to `window.location.pathname`

### 6.1 Current state

- Currently, breadcrumbs are built from `window.location.hash`
- The hash contains the path to the current directory: `#/files/foo/bar/`
- This is parsed by the frontend to create breadcrumb items

### 6.2 Migration to pathname

- Now we'll use `window.location.pathname` instead of `window.location.hash`
- The pathname contains the full path to the current directory: `/files/foo/bar/`
- This is more standard and doesn't require hash parsing

### 6.3 Update frontend code

- Replace `window.location.hash` with `window.location.pathname` in all components
- Update the routing logic to parse pathname instead of hash
- Update breadcrumb generation to use pathname segments

### 6.4 Benefits

- Cleaner URLs (no `#` in the address bar)
- Easier to share links (copy-paste the full URL)
- Better SEO (search engines can index the URLs)
- More standard routing (no hash-based routing)

### 6.5 Impact

- No breaking changes for users (URLs are still the same)
- The frontend will automatically adapt to the new routing
- Breadcrumbs will be built from the pathname, not the hash

---

## Phase 7: Case sensitivity decision

### 7.1 Current behavior

- Currently, `name` stores the original case as entered by the user
- File creation is case-sensitive: `foo` and `FOO` are different files
- This matches Linux behavior and is predictable

### 7.2 Decision

- Keep case-sensitive behavior for MVP
- `cached_path` stores the original case from the `name` field
- This means `foo` and `FOO` will have different `cached_path` values
- If a conflict occurs (e.g., `FOO` already exists and user creates `foo`), return a 409 error

### 7.3 Future improvements

- If needed, we can add a `path_key` field (lowercase) for case-insensitive matching
- This would allow cross-platform compatibility (Windows, macOS, Linux)
- For now, keep it simple and follow Linux behavior

### 7.4 Impact on cached_path

- `cached_path` preserves the original case from `name`
- `/a/foo/` and `/a/FOO/` are different paths
- This is consistent with Linux and predictable for users

---

## Phase 8: Testing

### 8.1 Backend tests

- Test `cached_path` generation for new directories
- Test `cached_path` update on move
- Test `cached_path` update on rename
- Test case sensitivity (case-sensitive)
- Test `path_depth` validation (MAX_PATH_LENGTH)
- Test breadcrumb generation from `cached_path`
- Test file operations (no `cached_path` needed)

### 8.2 Frontend tests

- Test breadcrumb generation from `window.location.pathname`
- Test navigation between directories
- Test file creation and upload
- Test directory move and rename
- Test trash operations
- Test sharing (public links)

### 8.3 Performance tests

- Test response time for deep directories (10+ levels)
- Test response time for large directories (1000+ files)
- Test response time for move operations (100+ descendants)
- Compare with previous implementation (CTE-based)

### 8.4 Edge cases

- Test empty directory names
- Test names with special characters
- Test names with Unicode characters
- Test names exceeding MAX_FILENAME_LENGTH (255)
- Test paths exceeding MAX_PATH_LENGTH (260)
- Test concurrent operations (race conditions)


## Phase 9: Breadcrumbs deprecation

### 9.1 Deprecation plan

- The `ancestors` field in `FsNodeListResponseSchema` is deprecated
- Replace all frontend uses of `ancestors` with `window.location.pathname`
- After migration, remove the `ancestors` field from the schema
- Update API documentation

### 9.2 Removal plan

- After `cached_path` is fully adopted (1-2 months after launch):
  - Remove `ancestors` from `FsNodeListResponseSchema`
  - Remove `get_fs_node_ancestors` utility
  - Remove `FsNodeAncestorSchema`
  - Update tests to remove ancestor-related test cases

### 9.3 Migration checklist

- [ ] All breadcrumb uses migrated to `pathname`
- [ ] `ancestors` field removed from schema
- [ ] All ancestor-related code removed
- [ ] Tests updated
- [ ] API documentation updated

## Phase 10: CTE deprecation

### 10.1 Deprecation plan

- The `get_fs_node_ancestors` CTE is deprecated
- Replace all CTE uses with `cached_path` lookups
- After migration, remove the CTE from the codebase

### 10.2 Removal plan

- After `cached_path` is fully adopted (1-2 months after launch):
  - Remove `get_fs_node_ancestors` function
  - Remove CTE-based ancestor lookups
  - Update tests to remove CTE-related test cases
  - Update documentation

### 10.3 Migration checklist

- [ ] All CTE uses replaced with `cached_path` lookups
- [ ] `get_fs_node_ancestors` removed
- [ ] All CTE-related code removed
- [ ] Tests updated
- [ ] Documentation updated


## Summary: What changes and why

| Change | Why | Benefit |
|--------|-----|---------|
| Add `cached_path` to directories | Current CTE-based breadcrumbs are slow | O(1) lookups, no recursion |
| Add `path_depth` to directories | Need O(1) validation of MAX_PATH_LENGTH | Faster validation |
| Remove `ancestors` from responses | Deprecated, replaced by `pathname` | Simpler API |
| Use `window.location.pathname` | Current hash-based approach is complex | Simpler, more reliable |
| Case-sensitive `cached_path` | Same as Linux, predictable behavior | Consistent with user expectations |

## Conclusion

This update introduces a significant improvement to the file system's performance and reliability.
By caching the path for directories and using it for breadcrumbs and lookups, we eliminate the need
for expensive CTE-based ancestor lookups.

The `path_depth` field provides O(1) validation of path lengths, preventing issues with deeply nested
directories. Case sensitivity is preserved to match user expectations and Linux behavior.

By migrating from hash-based navigation to pathname-based navigation, we simplify the frontend and
make it more consistent with other web applications.

Overall, this update addresses the key limitations of the current implementation and sets the
foundation for future improvements to the file system.

