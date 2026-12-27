const STORAGE_KEY = "polyfile.imageViewerLoadOriginalOnZoom";

// Whether the image viewer may fetch the original file once a zoom reveals
// more pixels than the largest preview. Stored per device, like the file view
// mode: it changes how media is fetched, not what the account may see. The
// viewer lives in core and is shared by the dashboard and public share apps,
// so the flag must live here, not in either app.
export const DEFAULT_LOAD_ORIGINAL_ON_ZOOM = true;

/**
 * The stored "load original on zoom" preference.
 *
 * Only the explicit string `"false"` disables it, so a missing, stale or
 * hand-edited value can never silently turn the feature off.
 *
 * @returns {boolean}
 */
export const loadOriginalOnZoom = () => {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "false";
  } catch {
    return DEFAULT_LOAD_ORIGINAL_ON_ZOOM;
  }
};

/**
 * Persist the "load original on zoom" preference.
 *
 * @param {boolean} enabled
 * @returns {void}
 */
export const saveOriginalOnZoom = (enabled) => {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // The browser may disable localStorage in private mode or tests.
  }
};