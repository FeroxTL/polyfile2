/*
 * FsNode model.
 */
export default class FsNode {
  constructor(data) {
    this.id = data.id || null;
    this.parent_id = data.parent_id || null;
    this.parent = data.parent || null;
    this.name = data.name || "";
    this.type = data.type || "";
    this.created_at = data.created_at || null;
    this.modified_at = data.modified_at || null;
    this.size = data.size || 0;
    this.mime_type = data.mime_type || "";
    this.md5 = data.md5 || "";
    this.file = data.file || "";
    this.download_url = data.download_url || "";
    this.preview_urls = data.preview_urls || {};
    this.share = data.share || null;
    // Shared folder link (symlink) fields; null for plain nodes.
    this.link_target_id = data.link_target_id || null;
    this.link_state = data.link_state || null;
    // Server-computed access capabilities, attached to every row by the
    // listing helper. Alias rows resolve against their target, so write
    // permission no longer needs a separate field of its own.
    this.access = data.access || null;
    // Owner display name (only the `current` node carries it).
    this.owner = data.owner || null;
    // Number of recipients with accepted access (owner-only, `current`).
    this.shared_with_count = data.shared_with_count ?? null;
    this.selected = false;
  }

  get is_shared() {
    return this.share !== null;
  }
}
