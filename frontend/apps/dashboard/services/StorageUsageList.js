import { API_V1_STORAGE_USAGE } from "../constants/endpoints";
import { apiRequest } from "@polyfile/core/services/apiRequest";
import { DashboardFsNode } from "../models/DashboardFsNode";
import { refreshQuotaIfLoaded } from "./Quota";

/**
 * The listing is always heaviest-first; the UI exposes no sort controls, so a
 * disabled chip just states the order (backend defaults are name/asc).
 */
const DEFAULT_SORT = "size";
const DEFAULT_ORDER = "desc";

/** HTTP code for a rejected cursor: the listing moved, restart from page one. */
const BAD_REQUEST_STATUS = 400;

/**
 * State and actions for the storage management view.
 *
 * One request backs the whole page: a cursor-paginated list of the user's own
 * files plus the space aggregates (total, by MIME type, by lifecycle state).
 * Only file nodes are listed, so no directory navigation is involved.
 */
export class StorageUsageListService {
  constructor() {
    this.sort = DEFAULT_SORT;
    this.order = DEFAULT_ORDER;
    // Active MIME-group filter, or ``null`` for the whole tree.
    this.group = null;

    this.results = [];
    this.totals = { bytes: 0, files: 0 };
    this.byType = [];
    this.byState = [];
    this.nextCursor = null;

    this.selected = new Set();
    // Row of the last plain/ctrl click; the starting point of shift ranges.
    this.anchorId = null;

    this.isLoading = false;
    this.isLoadingMore = false;
    this.error = null;
    this.loadMoreError = null;
    this.generation = 0;
  }

  get hasMore() {
    return Boolean(this.nextCursor);
  }

  /**
   * Load the first page and refresh the aggregates.
   *
   * @returns {Promise<void>}
   */
  load() {
    const generation = ++this.generation;
    this.isLoading = true;
    this.error = null;
    // A fresh load must not inherit the previous page's load failure.
    this.loadMoreError = null;
    this.results = [];
    this.nextCursor = null;
    // A fresh page replaces whatever the previous one had selected.
    this.selected.clear();
    this.anchorId = null;

    return apiRequest(API_V1_STORAGE_USAGE, {
      method: "GET",
      // ``group`` is only sent while a MIME-group filter is active.
      params: {
        sort: this.sort,
        order: this.order,
        ...(this.group ? { group: this.group } : {}),
      },
    })
      .then((data) => {
        if (generation !== this.generation) { return; }
        this.results = (data?.results || []).map((item) => new DashboardFsNode(item));
        this.totals = data?.total || { bytes: 0, files: 0 };
        this.byType = data?.by_type || [];
        this.byState = data?.by_state || [];
        this.nextCursor = data?.next_cursor ?? null;
      })
      .catch((error) => {
        if (generation !== this.generation) { return; }
        this.error = error;
      })
      .finally(() => {
        if (generation === this.generation) {
          this.isLoading = false;
        }
      });
  }

  /**
   * Append the next page of files.
   *
   * @returns {Promise<void>}
   */
  loadMore() {
    if (!this.hasMore || this.isLoading || this.isLoadingMore) {
      return Promise.resolve();
    }

    const { generation } = this;
    const cursor = this.nextCursor;
    this.isLoadingMore = true;
    this.loadMoreError = null;

    return apiRequest(API_V1_STORAGE_USAGE, {
      method: "GET",
      params: {
        sort: this.sort,
        order: this.order,
        cursor,
        ...(this.group ? { group: this.group } : {}),
      },
    })
      .then((data) => {
        if (generation !== this.generation) { return; }
        const knownIds = new Set(this.results.map((item) => item.id));
        const fresh = (data?.results || [])
          .map((item) => new DashboardFsNode(item))
          .filter((item) => !knownIds.has(item.id));
        this.results.push(...fresh);
        this.nextCursor = data?.next_cursor ?? null;
      })
      .catch((error) => {
        if (generation !== this.generation) { return Promise.resolve(); }
        // A cursor from an older listing is rejected by the server: restart.
        if (error?.code === BAD_REQUEST_STATUS) {
          this.nextCursor = null;
          return this.load();
        }
        this.loadMoreError = error;
        return Promise.resolve();
      })
      .finally(() => {
        if (generation === this.generation) {
          this.isLoadingMore = false;
        }
      });
  }

  /**
   * Update the row selection, mirroring the Files page (``FsNodeList``):
   * a plain click replaces the selection, Ctrl/Cmd toggles the row, Shift
   * selects the block from the anchor.
   *
   * @param {string} id - FsNode UUID of the file.
   * @param {Object} [options] - Modifier flags reported by the click.
   * @param {boolean} [options.additive] - Toggle instead of replace.
   * @param {boolean} [options.range] - Select from the anchor to `id`.
   * @returns {void}
   */
  selectEntry(id, { additive = false, range = false } = {}) {
    if (range) {
      this.selectRange(id, additive);
      return;
    }

    if (additive) {
      if (this.selected.has(id)) {
        this.selected.delete(id);
      } else {
        this.selected.add(id);
      }
      this.anchorId = id;
      return;
    }

    this.selected.clear();
    this.selected.add(id);
    this.anchorId = id;
  }

  /**
   * Select the contiguous block between the anchor row and `id`. Without an
   * anchor this behaves like a plain click. The anchor stays put, so repeated
   * Shift-clicks extend from the same base.
   *
   * @param {string} id - FsNode UUID of the clicked file.
   * @param {boolean} additive - Union the block with the current selection.
   * @returns {void}
   */
  selectRange(id, additive = false) {
    const targetIndex = this.results.findIndex((item) => item.id === id);
    if (targetIndex === -1) {
      return;
    }

    const anchorIndex = this.anchorId === null
      ? -1
      : this.results.findIndex((item) => item.id === this.anchorId);
    if (anchorIndex === -1) {
      this.selectEntry(id);
      return;
    }

    if (!additive) {
      this.selected.clear();
    }

    const start = Math.min(anchorIndex, targetIndex);
    const end = Math.max(anchorIndex, targetIndex);
    for (let index = start; index <= end; index += 1) {
      this.selected.add(this.results[index].id);
    }
  }

  /** Clear the whole selection. */
  clearSelected() {
    this.selected.clear();
    this.anchorId = null;
  }

  /**
   * Toggle the MIME-group filter; passing the active group again clears it.
   *
   * @param {string|null} group - Group key, or ``null`` to force clear.
   * @returns {void}
   */
  toggleGroup(group) {
    this.group = group && group !== this.group ? group : null;
  }

  /**
   * Selected files as result objects, in listing order.
   *
   * @returns {DashboardFsNode[]} Currently selected items.
   */
  getSelectedEntries() {
    return this.results.filter((item) => this.selected.has(item.id));
  }

  /**
   * Reload after a mutation (rename, delete, move, copy) and refresh quota.
   *
   * @returns {Promise<void>}
   */
  async reload() {
    await this.load();
    // A stale quota is not fatal here; the sidebar widget retries on its own.
    await refreshQuotaIfLoaded();
  }
}

export const StorageUsageList = new StorageUsageListService();