// Retry delays for preview images that are still being generated (423 Locked).
// Increasing intervals also throttle retries for previews that keep failing.
// eslint-disable-next-line no-magic-numbers -- delays are clearer as literal ms
export const PREVIEW_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 16000];

/**
 * Add the retry attempt to the query string so the browser sends a fresh
 * request instead of reusing its failed image response.
 *
 * @param {string} url - Preview URL.
 * @param {number} attempt - Retry attempt (0 keeps the URL unchanged).
 * @returns {string} URL for this attempt.
 */
export const withPreviewAttempt = (url, attempt) => {
  if (!url || !attempt) {
    return url;
  }
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}preview_retry=${attempt}`;
};
