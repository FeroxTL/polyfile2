/**
 * Media type checks shared by the file viewer and the file list:
 * which nodes can be rendered in the viewer and which open in a new tab.
 */

/**
 * Whether an FsNode can be shown in the image viewer (images and videos).
 *
 * @param {{mime_type?: string}} fsNode - The node to check.
 * @returns {boolean} True when the node is viewer media.
 */
export function isViewerMedia(fsNode) {
  const mimeType = String(fsNode.mime_type || "").toLowerCase();
  return mimeType.startsWith("image/") || mimeType.startsWith("video/");
}

/**
 * Whether an FsNode is a PDF document (opens in a new browser tab).
 *
 * The `.pdf` extension is a fallback for nodes without a useful mime type,
 * the same way `fileIcons.js` resolves icons.
 *
 * @param {{mime_type?: string, name?: string}} fsNode - The node to check.
 * @returns {boolean} True for PDF files.
 */
export function isPdf(fsNode) {
  const mimeType = String(fsNode.mime_type || "").toLowerCase();
  if (mimeType === "application/pdf") {return true;}
  return fsNode.name.toLowerCase().endsWith(".pdf");
}
