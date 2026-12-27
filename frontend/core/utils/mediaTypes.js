/**
 * Media type checks shared by the file viewer, the file list and the text
 * editor: which nodes can be rendered in the viewer, which open in a new tab,
 * and how large a file may be to open in the editor.
 */

/** Files bigger than this open in the viewer card, not the text editor. */
// 5Mb
export const EDITOR_MAX_FILE_SIZE = 5242880;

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

/** Structured/known text mime types that are not covered by the `text/` prefix. */
const TEXT_MIME_TYPES = new Set([
  "application/json",
  "application/javascript",
  "text/javascript",
  "application/xml",
  "text/xml",
  "application/yaml",
  "application/x-yaml",
  "text/yaml",
  "application/x-sh",
]);

/** Extension fallback for nodes without a useful mime type. */
const TEXT_EXTENSIONS = [
  ".txt", ".md", ".js", ".mjs", ".cjs", ".ts", ".json", ".csv", ".tsv",
  ".log", ".yaml", ".yml", ".xml", ".html", ".htm", ".css", ".scss",
  ".py", ".sh", ".ini", ".cfg", ".toml", ".sql", ".env",
];

/**
 * Whether an FsNode is a plain-text file (a candidate for the standalone
 * text editor page).
 *
 * The mime type decides first; the extension list is a fallback for nodes
 * stored without a useful mime type, the same way `fileIcons.js` works.
 *
 * @param {{mime_type?: string, name?: string}} fsNode - The node to check.
 * @returns {boolean} True for text files.
 */
export function isTextFile(fsNode) {
  const mimeType = String(fsNode.mime_type || "").toLowerCase();
  if (mimeType.startsWith("text/") || TEXT_MIME_TYPES.has(mimeType)) {
    return true;
  }
  const name = String(fsNode.name || "").toLowerCase();
  return TEXT_EXTENSIONS.some((extension) => name.endsWith(extension));
}
