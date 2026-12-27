/**
 * Map a file to a CodeMirror language mode and load it on demand.
 *
 * The language package is imported lazily so the editor bundle stays small;
 * files that match nothing (or are plain text) simply get no language support.
 */

/** Language keys resolved from a mime type. */
const LANGUAGE_BY_MIME = new Map([
  ["text/javascript", "javascript"],
  ["application/javascript", "javascript"],
  ["text/ecmascript", "javascript"],
  ["application/json", "json"],
  ["text/markdown", "markdown"],
  ["text/html", "html"],
  ["application/xhtml+xml", "html"],
  ["text/css", "css"],
  ["application/xml", "xml"],
  ["text/xml", "xml"],
  ["image/svg+xml", "xml"],
  ["text/yaml", "yaml"],
  ["application/x-yaml", "yaml"],
  ["text/x-python", "python"],
  ["text/python", "python"],
]);

/** Language keys resolved from a file extension (mime type wins when present). */
const LANGUAGE_BY_EXTENSION = new Map([
  [".js", "javascript"],
  [".mjs", "javascript"],
  [".cjs", "javascript"],
  [".ts", "javascript"],
  [".jsx", "javascript"],
  [".tsx", "javascript"],
  [".json", "json"],
  [".md", "markdown"],
  [".markdown", "markdown"],
  [".html", "html"],
  [".htm", "html"],
  [".xhtml", "html"],
  [".css", "css"],
  [".scss", "css"],
  [".less", "css"],
  [".xml", "xml"],
  [".svg", "xml"],
  [".yaml", "yaml"],
  [".yml", "yaml"],
  [".py", "python"],
  [".pyw", "python"],
]);

/**
 * Resolve the CodeMirror language key for a file.
 *
 * The mime type is authoritative; the extension is the fallback for nodes
 * stored without a useful mime type (same precedence as `mediaTypes.js`).
 *
 * @param {string} fileName - Leaf file name.
 * @param {string} [mimeType] - Node mime type, may be empty.
 * @returns {string|null} Language key, or null for plain/unknown text.
 */
export function languageKeyFor(fileName, mimeType) {
  const mime = String(mimeType || "").toLowerCase();
  if (mime && LANGUAGE_BY_MIME.has(mime)) {
    return LANGUAGE_BY_MIME.get(mime);
  }
  const name = String(fileName || "").toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot > 0) {
    const extension = name.slice(dot);
    if (LANGUAGE_BY_EXTENSION.has(extension)) {
      return LANGUAGE_BY_EXTENSION.get(extension);
    }
  }
  return null;
}

/**
 * Lazily import and build the CodeMirror language extension for a key.
 *
 * @param {string|null} key - Key from {@link languageKeyFor}.
 * @returns {Promise<Object|null>} Language extension, or null when unsupported.
 */
export async function loadLanguageExtension(key) {
  switch (key) {
    case "javascript": {
      const { javascript } = await import("@codemirror/lang-javascript");
      return javascript();
    }
    case "json": {
      const { json } = await import("@codemirror/lang-json");
      return json();
    }
    case "markdown": {
      const { markdown } = await import("@codemirror/lang-markdown");
      return markdown();
    }
    case "html": {
      const { html } = await import("@codemirror/lang-html");
      return html();
    }
    case "css": {
      const { css } = await import("@codemirror/lang-css");
      return css();
    }
    case "xml": {
      const { xml } = await import("@codemirror/lang-xml");
      return xml();
    }
    case "yaml": {
      const { yaml } = await import("@codemirror/lang-yaml");
      return yaml();
    }
    case "python": {
      const { python } = await import("@codemirror/lang-python");
      return python();
    }
    default:
      return null;
  }
}