import m from "mithril";

import {
  API_V1_FSNODE_BY_ID,
  API_V1_STORAGE_USAGE,
  API_V1_TRASH_ENTRY,
} from "../constants/endpoints";
import { apiRequest } from "@polyfile/core/services/apiRequest";
import { FsNodeList } from "@polyfile/core/services/FsNodeList";
import { StorageFsNode } from "../models/StorageFsNode";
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
 *
 * Pagination, selection and the cursor come from ``FsNodeList``; only the
 * request/response mapping (``results`` instead of ``children``, the
 * aggregates) and the MIME-group filter are specific to this endpoint.
 */
export class StorageUsageListService extends FsNodeList {
  constructor() {
    super(StorageFsNode);
    this.sort = DEFAULT_SORT;
    this.order = DEFAULT_ORDER;
    // Active MIME-group filter, or ``null`` for the whole tree.
    this.group = null;

    // Space aggregates returned alongside the first page.
    this.totals = { bytes: 0, files: 0 };
    this.byType = [];
    this.byState = [];
  }

  /**
   * Query params for a listing request, including the active group filter.
   *
   * @param {Object} [extra] - Extra params merged last.
   * @returns {Object} Params object.
   */
  buildParams(extra = {}) {
    const params = super.buildParams(extra);
    if (this.group) {
      params.group = this.group;
    }
    return params;
  }

  /**
   * Load the first page and refresh the aggregates.
   *
   * @param {string} [url] - Listing endpoint.
   * @param {Object} [params] - Extra query params.
   * @returns {Promise<void>}
   */
  load(url = API_V1_STORAGE_USAGE, params = {}) {
    if (this.xhr !== null) {
      this.xhr.abort();
    }
    this.abortLoadMore();

    const generation = ++this.generation;
    this.url = url;
    this.params = { ...params };
    this.resetPagination();

    return apiRequest(url, {
      method: "GET",
      params: this.buildParams(),
      config: (xhr) => { this.xhr = xhr; },
    })
    .then((data) => {
      if (generation !== this.generation) {
        return;
      }
      this.error = null;
      this.elements = (data?.results || []).map((item) => new StorageFsNode(item));
      this.totals = data?.total || { bytes: 0, files: 0 };
      this.byType = data?.by_type || [];
      this.byState = data?.by_state || [];
      this.nextCursor = data?.next_cursor ?? null;
      // A fresh page replaces whatever the previous one had selected.
      this.clearSelection();
    })
    .catch((error) => {
      if (generation === this.generation) {
        this.error = error;
      }
    })
    .finally(() => {
      if (generation === this.generation) {
        this.xhr = null;
      }
    });
  }

  /**
   * Append the next page of files.
   *
   * The endpoint returns ``results`` instead of ``children``, so the request
   * plumbing of ``FsNodeList.loadMore()`` is repeated with this mapping.
   *
   * @returns {Promise<void>} Resolves when the request settles.
   */
  loadMore() {
    if (!this.hasMore || this.isLoadingMore || this.is_loading || !this.url) {
      return Promise.resolve();
    }

    const { generation } = this;
    const cursor = this.nextCursor;
    this.isLoadingMore = true;
    this.loadMoreError = null;

    return apiRequest(this.url, {
      method: "GET",
      params: this.buildParams({ cursor }),
      config: (xhr) => { this.moreXhr = xhr; },
    })
    .then((data) => {
      if (generation !== this.generation) {
        return;
      }
      const knownIds = new Set(this.elements.map((item) => item.id));
      const fresh = (data?.results || [])
        .map((item) => new StorageFsNode(item))
        .filter((item) => !knownIds.has(item.id));
      this.elements.push(...fresh);
      this.nextCursor = data?.next_cursor ?? null;
    })
    .catch((error) => {
      if (generation !== this.generation) {
        return;
      }
      // A cursor from an older listing is rejected by the server: restart.
      if (error?.code === BAD_REQUEST_STATUS) {
        this.nextCursor = null;
        this.load(this.url, this.params);
        return;
      }
      // TODO: surface this through the Toasts once they exist.
      this.loadMoreError = error;
    })
    .finally(() => {
      if (generation === this.generation) {
        this.isLoadingMore = false;
        this.moreXhr = null;
      }
    });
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
   * Permanently delete one listed file.
   *
   * Trashed files have exactly one permanent-delete route: the trash
   * endpoint (the node endpoint rejects them with 404). Active files use the
   * node endpoint with the ``permanent`` flag, like the dashboard remove
   * modal. Callers refresh the listing themselves once the batch settles.
   *
   * @param {StorageFsNode} item - Selected row.
   * @returns {Promise<Object>} Backend response (deletion job id and status).
   */
  // The endpoints are module constants, not instance state; the method is an
  // instance method so callers can keep using the service object.
  // eslint-disable-next-line class-methods-use-this
  deletePermanent(item) {
    if (item.state === "trash") {
      return apiRequest(m.buildPathname(API_V1_TRASH_ENTRY, { id: item.id }), {
        method: "DELETE",
      });
    }
    return apiRequest(m.buildPathname(API_V1_FSNODE_BY_ID, { id: item.id }), {
      method: "DELETE",
      params: { permanent: "true" },
    });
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
