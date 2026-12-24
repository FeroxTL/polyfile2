// File list data
import { apiRequest } from "./apiRequest";
import Sorters from "../utils/sorters";
import FsNode from "../models/FsNode";

export const XHR_READY_STATE_DONE = 4;
const RESPONSE_BAD_REQUEST = 400;

/** Default page size requested from paginated listings. */
export const DEFAULT_LIMIT = 200;

/**
 * Autoloading stops after this many rendered rows; the user can continue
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
 * Whether the node is grouped with directories (directories and symlinks).
 *
 * @param {{type: string}} node - FsNode-like object.
 * @returns {boolean} `true` for directories and symlinks.
 */
const isDirectoryNode = (node) => node.type === "directory" || node.type === "symlink";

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
  const aDirectory = isDirectoryNode(a);
  const bDirectory = isDirectoryNode(b);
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
    // Base row for shift-click range selection; null until the first click.
    this.selectionAnchorId = null
    // Row holding the keyboard cursor (roving focus); null until the first click or arrow key press.
    this.cursorId = null
    // Set by moveCursor(): the rendered cursor row should take DOM focus.
    this.cursorFocusPending = false
    // Public shares clip the ancestor chain at the share root; its name stays hidden.
    this.stripShareRoot = false

    // Pagination and sorting state.
    // It lives in memory: navigation between directories keeps it, a full page reload resets it to name ascending.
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

  /**
   * Whether creating nodes in the current directory is allowed.
   *
   * Mirrors the server-side `current.access.can_write` flag (owner or editor
   * of a shared folder). The flag is only a UX hint: unknown (null) access
   * keeps the actions enabled, and the backend is the real gate.
   *
   * @returns {boolean}
   */
  get canWrite() {
    return this.current?.access?.can_write !== false
  }

  /**
   * @returns {FsNode|null} Row holding the keyboard cursor.
   */
  get cursorNode() {
    return this.elements.find((item) => item.id === this.cursorId) || null;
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

    return apiRequest(url, {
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
      this.clearSelection();
      this.nextCursor = data.next_cursor ?? null;
      // Paginated listings keep the server order: sorting the page client-side could disagree with the keyset position.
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

    return apiRequest(this.url, {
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
      // A stale cursor (e.g. the folder changed) would otherwise stick forever: restart from the first page once.
      if (error?.code === RESPONSE_BAD_REQUEST) {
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

  /**
   * Update the row selection.
   *
   * - No node clears the selection, which existing callers rely on.
   * - A plain click replaces the selection, anchors it and moves the cursor.
   * - `additive` (Ctrl/Cmd) toggles the clicked node, anchors it and moves
   *   the cursor.
   * - `range` (Shift) selects the contiguous block from the anchor to the
   *   clicked node, optionally unioned with the current selection.
   *
   * @param {FsNode|null} [fsNode] - Node to select; omit to clear.
   * @param {Object} [options] - Modifier flags reported by the click.
   * @param {boolean} [options.additive] - Toggle instead of replace.
   * @param {boolean} [options.range] - Select from the anchor to `fsNode`.
   * @returns {void}
   */
  selectFsNode(fsNode = null, { additive = false, range = false } = {}) {
    if (fsNode === null) {
      this.clearSelection();
      return;
    }

    if (range) {
      this.selectRange(fsNode, additive);
      return;
    }

    if (additive) {
      fsNode.selected = !fsNode.selected;
      this.setCursor(fsNode);
      this.selectionAnchorId = fsNode.id;
      return;
    }

    this.elements.forEach((item) => {
      item.selected = (item === fsNode)
    });
    this.setCursor(fsNode);
    this.selectionAnchorId = fsNode.id;
  }

  /**
   * Select every loaded row.
   *
   * The listing is paginated, so "all" means everything already rendered and
   * not every child the directory holds on the server.
   *
   * @returns {void}
   */
  selectAll() {
    this.elements.forEach((item) => {
      item.selected = true;
    });
  }

  /**
   * Deselect every row and forget the range anchor and keyboard cursor.
   *
   * @returns {void}
   */
  clearSelection() {
    this.elements.forEach((item) => {
      item.selected = false;
    });
    this.selectionAnchorId = null;
    this.cursorId = null;
    this.cursorFocusPending = false;
  }

  /**
   * @returns {Array} Currently selected nodes.
   */
  getSelected() {
    return this.elements.filter((item) => item.selected);
  }

  /**
   * Select the contiguous block between the anchor row and the target row.
   *
   * Without an anchor this behaves like a plain click on the target. When the
   * click is additive, the block is unioned with the current selection; the
   * anchor itself stays put so repeated shift-clicks extend from the same base.
   *
   * @param {FsNode} target - Row clicked with Shift held.
   * @param {boolean} additive - Union with the current selection.
   * @returns {void}
   */
  selectRange(target, additive = false) {
    const targetIndex = this.elements.findIndex((item) => item.id === target.id);
    if (targetIndex === -1) {
      return;
    }

    const anchorIndex = this.selectionAnchorId === null
      ? -1
      : this.elements.findIndex((item) => item.id === this.selectionAnchorId);
    if (anchorIndex === -1) {
      this.selectFsNode(target);
      return;
    }

    if (!additive) {
      this.elements.forEach((item) => {
        item.selected = false;
      });
    }

    const start = Math.min(anchorIndex, targetIndex);
    const end = Math.max(anchorIndex, targetIndex);
    for (let index = start; index <= end; index += 1) {
      this.elements[index].selected = true;
    }

    this.setCursor(target);
  }

  /**
   * Move the keyboard cursor to a row without changing the selection.
   *
   * @param {FsNode|null} [fsNode] - Target row; null clears the cursor.
   * @param {Object} [options] - Focus flags.
   * @param {boolean} [options.focus] - Request DOM focus on the next render.
   * @returns {void}
   */
  setCursor(fsNode = null, { focus = false } = {}) {
    const nextId = fsNode === null ? null : fsNode.id;
    // Re-anchoring a cursor the list already holds (selectFsNode() right
    // after moveCursor(), as the arrow-key handlers do) must not drop a
    // pending focus request, or the cursor row never receives DOM focus.
    if (nextId !== null && this.cursorId === nextId) {
      this.cursorFocusPending = Boolean(focus) || this.cursorFocusPending;
      return;
    }
    this.cursorId = nextId;
    this.cursorFocusPending = Boolean(focus) && nextId !== null;
  }

  /**
   * Move the keyboard cursor by a signed number of rows.
   *
   * Movement clamps at the list edges. Without a cursor, both directions
   * start at the first row. The selection is left untouched: callers pair
   * this with selectFsNode() to also move or extend the selection.
   *
   * @param {number} delta - Signed row offset, typically 1 or -1.
   * @param {Object} [options] - Focus flags, see setCursor.
   * @returns {FsNode|null} Row holding the cursor after the move.
   */
  moveCursor(delta, { focus = true } = {}) {
    if (this.elements.length === 0) {
      return null;
    }

    const index = this.cursorId === null
      ? -1
      : this.elements.findIndex((item) => item.id === this.cursorId);
    const nextIndex = index === -1
      ? 0
      : Math.min(Math.max(index + delta, 0), this.elements.length - 1);
    const node = this.elements[nextIndex];
    this.setCursor(node, { focus });
    return node;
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
