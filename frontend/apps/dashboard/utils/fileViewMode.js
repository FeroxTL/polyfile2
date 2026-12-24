import { FILE_VIEW_MODES, DEFAULT_FILE_VIEW_MODE } from "@polyfile/core/components/FsNodeListView";

const STORAGE_KEY = "polyfile.fileViewMode";

/**
 * The stored file list view mode.
 *
 * Anything missing or invalid falls back to the default, so a hand-edited or
 * stale key can never break the listing.
 *
 * @returns {string} One of `FILE_VIEW_MODES`.
 */
export const loadFileViewMode = () => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return FILE_VIEW_MODES.includes(stored) ? stored : DEFAULT_FILE_VIEW_MODE;
  } catch {
    return DEFAULT_FILE_VIEW_MODE;
  }
};

/**
 * Persist the chosen view mode.
 *
 * @param {string} mode - One of `FILE_VIEW_MODES`.
 * @returns {void}
 */
export const saveFileViewMode = (mode) => {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // The browser may disable localStorage in private mode or tests.
  }
};
