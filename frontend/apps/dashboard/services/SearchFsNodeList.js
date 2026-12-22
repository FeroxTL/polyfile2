import { apiRequest } from "@polyfile/core/services/apiRequest";

import { API_V1_FSNODE_SEARCH } from "../constants/endpoints";
import {
  BAD_REQUEST_STATUS,
  DEFAULT_SEARCH_LIMIT,
  MODIFIED_PRESETS,
  NODE_TYPES,
  SORT_FIELDS,
  SORT_ORDERS,
} from "../constants/search";
import { DashboardFsNode } from "../models/DashboardFsNode";
import {
  readUrlParams,
  setFromUrlParams,
  updateUrl,
} from "./searchUrl";

/**
 * Dashboard file search service.
 *
 * Owns the current search query, filters and result list. State is synced
 * with the URL query string so searches are bookmarkable.
 */
export class SearchFsNodeListService {
  constructor() {
    this.query = "";
    this.nodeType = null;
    this.mimeGroup = null;
    this.modifiedPreset = null;
    this.modifiedAfter = null;
    this.modifiedBefore = null;
    this.sort = SORT_FIELDS.NAME;
    this.order = SORT_ORDERS.ASC;

    this.results = [];
    this.nextCursor = null;
    this.isLoading = false;
    this.isLoadingMore = false;
    this.error = null;
    this.loadMoreError = null;
    this.xhr = null;
    this.moreXhr = null;
    this.generation = 0;
  }

  get hasMore() {
    return Boolean(this.nextCursor);
  }

  get hasActiveFilters() {
    return Boolean(this.nodeType || this.mimeGroup || this.modifiedPreset);
  }

  /**
   * Build the request params object from current state.
   *
   * @returns {Object} Params for the search API.
   */
  buildParams(extra = {}) {
    const params = {
      q: this.query,
      limit: DEFAULT_SEARCH_LIMIT,
      ...extra,
    };

    if (this.nodeType) {
      params.type = this.nodeType;
    }
    if (this.mimeGroup) {
      params.mime_group = this.mimeGroup;
    }
    if (this.modifiedPreset) {
      params.modified = this.modifiedPreset;
      if (this.modifiedPreset === MODIFIED_PRESETS.CUSTOM) {
        if (this.modifiedAfter) {
          params.modified_after = this.modifiedAfter;
        }
        if (this.modifiedBefore) {
          params.modified_before = this.modifiedBefore;
        }
      }
    }

    params.sort = this.sort;
    params.order = this.order;

    return params;
  }

  /**
   * Read search state from the current URL query string.
   *
   * @returns {Object} The parsed state.
   */
  static readUrlParams() {
    return readUrlParams();
  }

  /**
   * Apply parsed URL params to the service state.
   *
   * @param {Object} urlParams - Params from `readUrlParams()`.
   * @returns {void}
   */
  setFromUrlParams(urlParams) {
    setFromUrlParams(this, urlParams);
  }

  /**
   * Push the current state to the URL query string without reloading.
   *
   * @returns {void}
   */
  updateUrl() {
    updateUrl(this);
  }

  /**
   * Execute a new search from the first page.
   *
   * @returns {Promise<void>}
   */
  search() {
    if (this.xhr !== null) {
      this.xhr.abort();
    }
    if (this.moreXhr !== null) {
      this.moreXhr.abort();
    }

    const generation = ++this.generation;
    this.isLoading = true;
    this.isLoadingMore = false;
    this.error = null;
    // A fresh search must not inherit the previous page's load failure.
    this.loadMoreError = null;
    this.results = [];
    this.nextCursor = null;

    this.updateUrl();

    if (!this.query.trim()) {
      this.isLoading = false;
      return Promise.resolve();
    }

    return apiRequest(API_V1_FSNODE_SEARCH, {
      method: "GET",
      params: this.buildParams(),
      config: (xhr) => { this.xhr = xhr; },
    })
      .then((data) => {
        if (generation !== this.generation) { return; }
        this.results = (data.results || []).map((item) => new DashboardFsNode(item));
        this.nextCursor = data.next_cursor ?? null;
      })
      .catch((error) => {
        if (generation !== this.generation) { return; }
        this.error = error;
      })
      .finally(() => {
        if (generation === this.generation) {
          this.xhr = null;
          this.isLoading = false;
        }
      });
  }

  /**
   * Append the next page of search results.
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

    return apiRequest(API_V1_FSNODE_SEARCH, {
      method: "GET",
      params: this.buildParams({ cursor }),
      config: (xhr) => { this.moreXhr = xhr; },
    })
      .then((data) => {
        if (generation !== this.generation) { return; }
        const knownIds = new Set(this.results.map((item) => item.id));
        const fresh = (data.results || [])
          .map((item) => new DashboardFsNode(item))
          .filter((item) => !knownIds.has(item.id));
        this.results.push(...fresh);
        this.nextCursor = data.next_cursor ?? null;
      })
      .catch((error) => {
        if (generation !== this.generation) { return Promise.resolve(); }
        if (error?.code === BAD_REQUEST_STATUS) {
          this.nextCursor = null;
          return this.search();
        }
        this.loadMoreError = error;
        return Promise.resolve();
      })
      .finally(() => {
        if (generation === this.generation) {
          this.isLoadingMore = false;
          this.moreXhr = null;
        }
      });
  }

  setQuery(query) {
    this.query = query;
    return this.search();
  }

  setNodeType(nodeType) {
    this.nodeType = nodeType;
    return this.search();
  }

  setMimeGroup(mimeGroup) {
    this.mimeGroup = mimeGroup;
    return this.search();
  }

  /**
   * Set the combined type / MIME-group filter.
   *
   * ``value`` is either a node type (``file`` or ``directory``) or a MIME
   * group key. MIME groups implicitly restrict results to files.
   *
   * @param {string|null} value - "file", "directory" or a MIME group key.
   * @returns {Promise<void>}
   */
  setTypeFilter(value) {
    if (value === NODE_TYPES.FILE || value === NODE_TYPES.DIRECTORY) {
      this.nodeType = value;
      this.mimeGroup = null;
    } else if (value) {
      this.nodeType = NODE_TYPES.FILE;
      this.mimeGroup = value;
    } else {
      this.nodeType = null;
      this.mimeGroup = null;
    }
    return this.search();
  }

  setModifiedPreset(preset) {
    this.modifiedPreset = preset;
    this.modifiedAfter = null;
    this.modifiedBefore = null;
    return this.search();
  }

  setModifiedCustomRange(after, before) {
    this.modifiedPreset = MODIFIED_PRESETS.CUSTOM;
    this.modifiedAfter = after;
    this.modifiedBefore = before;
    return this.search();
  }

  setSort(sort, order) {
    this.sort = sort;
    this.order = order;
    return this.search();
  }

  clearFilters() {
    this.nodeType = null;
    this.mimeGroup = null;
    this.modifiedPreset = null;
    this.modifiedAfter = null;
    this.modifiedBefore = null;
    return this.search();
  }
}

export const SearchFsNodeList = new SearchFsNodeListService();
