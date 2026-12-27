/**
 * The `?image=<uuid>` query param ties the file viewer's open file to the URL:
 * Back closes the viewer instead of leaving the folder, and a copied link
 * reopens both the folder and the file. The folder listing owns the path; the
 * param only selects the file.
 */

const IMAGE_PARAM = "image";

/**
 * Read the open file's node id from the current URL.
 *
 * @returns {string|null} The `image` param or null.
 */
export const readImageUrl = () => (
  new URLSearchParams(window.location.search).get(IMAGE_PARAM)
);

const writeImageUrl = (nodeId, push) => {
  const params = new URLSearchParams(window.location.search);
  if (nodeId === null) {
    params.delete(IMAGE_PARAM);
  } else {
    params.set(IMAGE_PARAM, nodeId);
  }
  const query = params.toString();
  const url = `${window.location.pathname}${query ? `?${query}` : ""}`;
  if (push) {
    window.history.pushState(null, "", url);
  } else {
    window.history.replaceState(null, "", url);
  }
};

/**
 * Add a history entry pointing at the file, so browser Back closes the viewer.
 *
 * @param {string} nodeId - Node id to show.
 * @returns {void}
 */
export const pushImageUrl = (nodeId) => writeImageUrl(nodeId, true);

/**
 * Point the current history entry at the file, without adding an entry.
 *
 * @param {string} nodeId - Node id to show.
 * @returns {void}
 */
export const replaceImageUrl = (nodeId) => writeImageUrl(nodeId, false);

/**
 * Drop the param from the current entry, keeping the rest of the query.
 *
 * @returns {void}
 */
export const clearImageUrl = () => {
  if (readImageUrl() !== null) {
    writeImageUrl(null, false);
  }
};
