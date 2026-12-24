import FsNode from "@polyfile/core/models/FsNode";

/**
 * Storage usage row: a base node plus the lifecycle state badge
 * (``active``, ``trash`` or ``pending_purge``) and the server-computed
 * ``can_purge`` flag for the permanent-delete action.
 */
export class StorageFsNode extends FsNode {
  constructor(data) {
    super(data);
    this.state = data.state || "active";
    // Active files and top-level trash entries can be purged; files nested
    // inside a trashed folder and pending-purge rows can not.
    this.can_purge = data.can_purge !== false;
  }
}
