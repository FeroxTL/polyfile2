import FsNode from "@polyfile/core/models/FsNode";

/**
 * Trash entry: a base node plus the deletion metadata the trash API adds.
 *
 * ``is_shared`` arrives as a server-computed boolean (not a ``share`` object),
 * so the base getter is overridden instead of assigning the field.
 */
export class TrashFsNode extends FsNode {
  constructor(data) {
    super(data);
    this.trashed_at = data.trashed_at || null;
    this.trash_purge_after = data.trash_purge_after || null;
    this.trashed_by = data.trashed_by || null;
    this.can_purge = data.can_purge !== false;
    this.shared = Boolean(data.is_shared);
  }

  get is_shared() {
    return this.shared;
  }
}
