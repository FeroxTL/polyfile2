// File list data
import m from "mithril";
import Sorters from "../utils/sorters";
import FsNode from "../models/FsNode";

export const XHR_READY_STATE_DONE = 4;

/** Default page size requested from paginated listings. */
export const DEFAULT_LIMIT = 200;

/**
 * Auto-loading stops after this many rendered rows; the user can continue
 * with the explicit "Load more" button. Keeps the DOM bounded on huge folders.
 */
export const AUTO_LOAD_MAX_ELEMENTS = 2000;

/**
 * Compare two sort values, keeping missing values last.
 *
 * @param {*} a - Left value.
 * @param {*} b - Right value.
 * @returns {number} Negative, zero or positive.
 */
const compareValues = (a, b) => {
  if (a === b) {
    return 0;
  }
  if (a === null || typeof a === "undefined") {
    return 1;
  }
  if (b === null || typeof b === "undefined") {
    return -1;
  }
  return a < b ? -1 : 1;
};

/**
 * Client-side comparator matching the canonical server-side listing order.
 *
 * Used only for optimistic inserts and in-place updates: paginated listings
 * keep the order returned by the server.
 *
 * @param {string} sort - `name`, `size`, `created_at` or `modified_at`.
 * @param {string} order - `asc` or `desc`.
 * @returns {Function} Comparator for two FsNode-like objects.
 */
export const makeServerComparator = (sort, order) => (a, b) => {
  const aDirectory = a.type === "directory";
  const bDirectory = b.type === "directory";
  if (aDirectory !== bDirectory) {
    return aDirectory ? -1 : 1;
  }

  const aKey = sort === "name" ? (a.name || "").toLowerCase() : a[sort];
  const bKey = sort === "name" ? (b.name || "").toLowerCase() : b[sort];
  const direction = order === "desc" ? -1 : 1;

  const primary = compareValues(aKey, bKey);
  if (primary !== 0) {
    return primary * direction;
  }

  return compareValues((a.name || "").toLowerCase(), (b.name || "").toLowerCase())
    || compareValues(a.name || "", b.name || "")
    || compareValues(a.id || "", b.id || "");
};

export class FsNodeList {
  constructor(FsNodeCls = FsNode) {
    this.FsNodeCls = FsNodeCls
    this.current = null
    this.ancestors = []
    this.elements = []
    this.error = null
    this.xhr = null
    // Public shares clip the ancestor chain at the share root; its name stays hidden.
    this.stripShareRoot = false

    // Pagination and sorting state. It lives in memory: navigation between
    // directories keeps it, a full page reload resets it to name ascending.
    this.url = null
    this.params = {}
    this.sort = "name"
    this.order = "asc"
    this.pageLimit = DEFAULT_LIMIT
    // Set to false for listings that return every child at once.
    this.serverSideSort = true
    this.nextCursor = null
    this.isLoadingMore = false
    this.loadMoreError = null
    this.moreXhr = null
    // Guards stale responses after a reload aborts an in-flight request.
    this.generation = 0
  }

  /**
   * Nodes of the breadcrumb chain, excluding the virtual root: the ancestor
   * chain (clipped at the share root for public shares) and the current node.
   */
  get breadcrumbNodes() {
    if (this.current === null) {
      return [];
    }

    const nodes = this.ancestors.slice(this.stripShareRoot ? 1 : 0);
    // The share root has its parent_id masked and must render as "/".
    if (this.current.parent_id || !this.stripShareRoot) {
      nodes.push(this.current);
    }
    return nodes.filter((node) => node.name);
  }

  /**
   * Names of the directories leading to the current node, including its own.
   *
   * The backend no longer ships `path` in list responses; the ancestor chain
   * (ancestors + current name) fully determines it.
   */
  get pathSegments() {
    return this.breadcrumbNodes.map((node) => node.name);
  }

  /**
   * Display path of the current node, e.g. "/root/sub".
   */
  get path() {
    return `/${this.pathSegments.join("/")}`;
  }

  get is_loading() {
    return this.xhr !== null && this.xhr.readyState !== XHR_READY_STATE_DONE;
  }

  get has_error() {
    return this.error !== null;
  }

  /** Whether another page is available. */
  get hasMore() {
    return Boolean(this.nextCursor);
  }

  /**
   * Sorter configured for the currently listed node.
   *
   * @returns {Function} Comparator for `this.elements`.
   */
  getSorter() {
    if (!this.serverSideSort) {
      return Sorters[this.current?.sorting || "default"] || Sorters.default;
    }
    return makeServerComparator(this.sort, this.order);
  }

  /**
   * Sort the current elements in place.
   *
   * @returns {void}
   */
  sortElements() {
    this.elements.sort(this.getSorter());
  }

  /**
   * Query params for a listing request, including pagination when enabled.
   *
   * @param {Object} [extra] - Extra params merged last.
   * @returns {Object} Params object.
   */
  buildParams(extra = {}) {
    const params = { ...this.params, ...extra };
    if (this.serverSideSort) {
      params.limit = this.pageLimit;
      params.sort = this.sort;
      params.order = this.order;
    }
    return params;
  }

  /**
   * Reset the page position; used before every first-page request.
   *
   * @returns {void}
   */
  resetPagination() {
    this.nextCursor = null;
    this.loadMoreError = null;
    this.isLoadingMore = false;
  }

  /**
   * Abort an in-flight "load more" request, if any.
   *
   * @returns {void}
   */
  abortLoadMore() {
    if (this.moreXhr !== null) {
      this.moreXhr.abort();
    }
    this.moreXhr = null;
    this.isLoadingMore = false;
  }

  load(url, params) {
    if (this.xhr !== null) {this.xhr.abort();}
    this.abortLoadMore();

    const generation = ++this.generation;
    this.url = url;
    this.params = { ...(params || {}) };
    this.resetPagination();

    return m.request(url, {
      method: "GET",
      params: this.buildParams(),
      config: (xhr) => {this.xhr = xhr},
    })
    .then((data) => {
      if (generation !== this.generation) {return;}
      this.error = null;
      this.current = new this.FsNodeCls(data.current);
      this.ancestors = data.ancestors || [];

      this.elements = data.children.map((child) => new this.FsNodeCls(child));
      this.nextCursor = data.next_cursor ?? null;
      // Paginated listings keep the server order: sorting the page client-side
      // could disagree with the keyset position.
      if (!this.serverSideSort) {
        this.sortElements();
      }
    })
    .catch(error => {
      if (generation === this.generation) {
        this.error = error;
      }
    }).finally(() => {
      if (generation === this.generation) {
        this.xhr = null;
      }
    });
  }

  /**
   * Append the next page of children.
   *
   * Uses a dedicated XHR so the initial `is_loading` state is not affected.
   * Rows already present are skipped (id-keyed deduplication).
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

    return m.request(this.url, {
      method: "GET",
      params: this.buildParams({ cursor }),
      config: (xhr) => {this.moreXhr = xhr},
    })
    .then((data) => {
      if (generation !== this.generation) {return;}
      const knownIds = new Set(this.elements.map((item) => item.id));
      const fresh = data.children
        .map((child) => new this.FsNodeCls(child))
        .filter((item) => !knownIds.has(item.id));
      this.elements.push(...fresh);
      this.nextCursor = data.next_cursor ?? null;
    })
    .catch((error) => {
      if (generation !== this.generation) {return;}
      // A stale cursor (e.g. the folder changed) would otherwise stick
      // forever: restart from the first page once.
      if (error?.code === 400) {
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
   * Change the server-side sort and reload the first page.
   *
   * @param {string} sort - `name`, `size`, `created_at` or `modified_at`.
   * @param {string} order - `asc` or `desc`.
   * @returns {Promise<void>}
   */
  setSort(sort, order) {
    this.sort = sort;
    this.order = order;
    if (!this.url) {
      return Promise.resolve();
    }
    return this.load(this.url, this.params);
  }

  selectFsNode(fsNode) {
    // Select fs_node and remove selection from others
    this.elements.forEach((item) => {
      item.selected = (item === fsNode)
    });
  }

  /**
   * Add FsNode respecting sorting
   */
  addFsNode(fsNode) {
    if (this.elements.some((item) => item.id === fsNode.id)) {
      return this.elements;
    }
    this.elements.push(fsNode);
    this.sortElements();
    return this.elements;
  }
}
