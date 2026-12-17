import { apiRequest } from "@polyfile/core/services/apiRequest";

import { API_V1_QUOTA } from "../constants/endpoints";

/** Short client-side cache TTL, so opening the modal does not refetch. */
export const CACHE_TTL_MS = 30000;

/** How often the dashboard polls for a fresher quota payload. */
const AUTO_REFRESH_INTERVAL_MS = 60000;

const HTTP_PAYLOAD_TOO_LARGE = 413;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_INSUFFICIENT_STORAGE = 507;

/** HTTP codes that reflect the current quota counters and deserve a refresh. */
export const QUOTA_REFRESH_CODES = new Set([
  HTTP_PAYLOAD_TOO_LARGE,
  HTTP_TOO_MANY_REQUESTS,
  HTTP_INSUFFICIENT_STORAGE,
]);

/**
 * Whether an API rejection is quota-related and should refresh the widget.
 *
 * @param {Object} error - Rejection value from m.request.
 * @returns {boolean} True when the error code demands an up-to-date payload.
 */
export const isQuotaError = (error) => QUOTA_REFRESH_CODES.has(error?.code);

export const DANGER_PERCENT = 90;
export const WARNING_PERCENT = 70;

/** Below this percentage the label reads "<0.1%" instead of "0.0%". */
const MIN_VISIBLE_PERCENT = 0.1;

/** Dimension keys that are not tracked against a cumulative allowance. */
const NON_CUMULATIVE_KEYS = new Set(["max_file_size"]);

/**
 * Choose the dimension the compact sidebar bar represents.
 *
 * ``bytes`` wins when it is limited; otherwise the limited dimension with the
 * highest usage percentage.
 *
 * @param {Object[]} limits - ``limits`` array from the quota payload.
 * @returns {Object|null} Selected limit entry or null when nothing is limited.
 */
export const primaryLimit = (limits) => {
  const list = Array.isArray(limits) ? limits : [];
  const limited = list.filter(
    (entry) => entry && entry.limit !== null && !NON_CUMULATIVE_KEYS.has(entry.key),
  );
  if (limited.length === 0) {
    return null;
  }

  const bytes = limited.find((entry) => entry.key === "bytes");
  if (bytes) {
    return bytes;
  }

  return limited.reduce(
    (best, entry) => ((entry.percent ?? 0) > (best.percent ?? 0) ? entry : best),
    limited[0],
  );
};

/**
 * Bootstrap 5 progress bar color for a usage percentage.
 *
 * @param {number|null} percent - Usage percentage.
 * @returns {string} ``bg-*`` utility class.
 */
export const percentClass = (percent) => {
  if (typeof percent !== "number") {
    return "bg-secondary";
  }
  if (percent > DANGER_PERCENT) {
    return "bg-danger";
  }
  if (percent >= WARNING_PERCENT) {
    return "bg-warning";
  }
  return "bg-success";
};

/**
 * Format a usage percentage for display.
 *
 * @param {number|null} percent - Usage percentage.
 * @returns {string} e.g. "4.2%", "<0.1%" or "—".
 */
export const formatPercent = (percent) => {
  if (typeof percent !== "number") {
    return "—";
  }
  if (percent > 0 && percent < MIN_VISIBLE_PERCENT) {
    return "<0.1%";
  }
  return `${percent.toFixed(1)}%`;
};

/**
 * Quota status service: fetch, cache and refresh ``GET /api/v1/quota/``.
 *
 * The payload drives both the compact sidebar bar and the details modal, so it
 * is kept in one place and shared by every consumer.
 */
export class QuotaService {
  constructor() {
    this.data = null;
    this.error = null;
    this.loading = false;
    this.loadedAt = 0;
    this._autoRefreshInterval = null;
    this._visibilityHandler = null;
  }

  /**
   * Reset the client cache. Intended for tests and a fresh document load.
   *
   * @returns {void}
   */
  reset() {
    this.data = null;
    this.error = null;
    this.loading = false;
    this.loadedAt = 0;
    this.stopAutoRefresh();
  }

  /**
   * Start a background refresh timer that honours tab visibility.
   *
   * The timer only fires when the document is visible. When the user returns
   * to a tab that was hidden long enough for the cache to stale, a refresh is
   * triggered immediately.
   *
   * @returns {void}
   */
  startAutoRefresh() {
    if (typeof document === "undefined" || this._autoRefreshInterval) {
      return;
    }

    this._autoRefreshInterval = setInterval(() => {
      if (!document.hidden) {
        this._refreshIfStale();
      }
    }, AUTO_REFRESH_INTERVAL_MS);

    this._visibilityHandler = () => {
      if (!document.hidden) {
        this._refreshIfStale();
      }
    };
    document.addEventListener("visibilitychange", this._visibilityHandler);
  }

  /**
   * Tear down the background refresh timer and visibility listener.
   *
   * @returns {void}
   */
  stopAutoRefresh() {
    if (this._autoRefreshInterval) {
      clearInterval(this._autoRefreshInterval);
      this._autoRefreshInterval = null;
    }
    if (this._visibilityHandler) {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", this._visibilityHandler);
      }
      this._visibilityHandler = null;
    }
  }

  /**
   * Refresh the cached payload only when it is stale.
   *
   * @returns {Promise<Object|null>|null} Refresh promise, or null when skipped.
   * @private
   */
  _refreshIfStale() {
    if (this.data === null) {
      return null;
    }
    if (Date.now() - this.loadedAt < CACHE_TTL_MS) {
      return null;
    }
    return this.refresh();
  }

  /** @returns {boolean} Whether the last fetch returned a usable payload. */
  get isLoaded() {
    return this.data !== null;
  }

  /** @returns {boolean} Whether quotas are enabled for the current user. */
  get enabled() {
    return Boolean(this.data?.enabled);
  }

  /**
   * Percentage of the primary dimension, if any.
   *
   * @returns {number|null} Usage percentage or null when unlimited.
   */
  get primaryPercent() {
    return primaryLimit(this.data?.limits)?.percent ?? null;
  }

  /**
   * Fetch the quota payload, honouring the short cache TTL.
   *
   * @param {boolean} force - Skip the cache and refetch.
   * @returns {Promise<Object|null>} Payload or null when the request failed.
   */
  async load(force = false) {
    const fresh = this.data !== null && (Date.now() - this.loadedAt) < CACHE_TTL_MS;
    if (!force && fresh) {
      return this.data;
    }

    this.loading = true;
    try {
      const data = await apiRequest({ method: "GET", url: API_V1_QUOTA });
      this.data = data || { enabled: false, limits: [] };
      this.error = null;
      this.loadedAt = Date.now();
      return this.data;
    } catch (error) {
      this.error = error;
      return null;
    } finally {
      this.loading = false;
    }
  }

  /**
   * Drop the cache and refetch, e.g. after an upload, delete or share change.
   *
   * @returns {Promise<Object|null>} Fresh payload or null when the request failed.
   */
  refresh() {
    return this.load(true);
  }

  /**
   * Name of the policy that produced the current limits.
   *
   * @returns {string|null} e.g. "group:premium" or null when unlimited.
   */
  get source() {
    return this.data?.source ?? null;
  }

  /**
   * Per-file size limit in bytes.
   *
   * @returns {number|null} Limit or null when unlimited/not loaded.
   */
  get maxFileSize() {
    const entry = this.data?.limits?.find((item) => item.key === "max_file_size");
    return entry?.limit ?? null;
  }
}

export const Quota = new QuotaService();

/**
 * Refresh the quota payload only when it has already been loaded.
 *
 * Mutation paths (upload, delete, trash, share) call this after a successful
 * request. Users who never opened the quota UI pay no extra API call, and
 * unit tests that exercise those paths keep their request counts unchanged.
 *
 * @returns {Promise<Object|null>|null} Refresh promise, or null when skipped.
 */
export const refreshQuotaIfLoaded = () => {
  if (Quota.data === null) {
    return null;
  }
  return Quota.refresh();
};
