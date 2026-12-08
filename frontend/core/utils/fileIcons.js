/**
 * Maps an FsNode to a FontAwesome icon class for the file list.
 *
 * Resolution order: node type (directory), mime type category, then file
 * extension as a fallback for nodes without a useful mime type. Unknown
 * files fall back to the generic `fa-file` icon.
 */

// Mime subtypes that identify an archive regardless of the exact label.
const ARCHIVE_MIME_PARTS = [
  "zip",
  "x-7z",
  "x-rar",
  "x-tar",
  "gzip",
  "x-bzip",
  "x-xz",
  "compress",
];

const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "tiff", "heic"];
const AUDIO_EXTENSIONS = ["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus"];
const VIDEO_EXTENSIONS = ["mp4", "mkv", "webm", "mov", "avi", "m4v", "mpg", "mpeg"];
const ARCHIVE_EXTENSIONS = ["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar"];
const TEXT_EXTENSIONS = ["txt", "md", "log", "rtf", "nfo"];
const CODE_EXTENSIONS = [
  "js", "ts", "jsx", "tsx", "py", "java", "c", "cpp", "h", "hpp", "cs", "go",
  "rs", "rb", "php", "css", "scss", "html", "json", "yml", "yaml", "xml",
  "sh", "bat", "sql", "toml", "ini", "cfg",
];

const EXTENSION_ICON_CLASSES = {
  pdf: "fa-file-pdf",
  doc: "fa-file-word",
  docx: "fa-file-word",
  odt: "fa-file-word",
  xls: "fa-file-excel",
  xlsx: "fa-file-excel",
  ods: "fa-file-excel",
  csv: "fa-file-csv",
  ppt: "fa-file-powerpoint",
  pptx: "fa-file-powerpoint",
  odp: "fa-file-powerpoint",
};

for (const extension of IMAGE_EXTENSIONS) {
  EXTENSION_ICON_CLASSES[extension] = "fa-file-image";
}
for (const extension of AUDIO_EXTENSIONS) {
  EXTENSION_ICON_CLASSES[extension] = "fa-file-audio";
}
for (const extension of VIDEO_EXTENSIONS) {
  EXTENSION_ICON_CLASSES[extension] = "fa-file-video";
}
for (const extension of ARCHIVE_EXTENSIONS) {
  EXTENSION_ICON_CLASSES[extension] = "fa-file-zipper";
}
for (const extension of TEXT_EXTENSIONS) {
  EXTENSION_ICON_CLASSES[extension] = "fa-file-lines";
}
for (const extension of CODE_EXTENSIONS) {
  EXTENSION_ICON_CLASSES[extension] = "fa-file-code";
}

/**
 * Icon class for a known mime type, or null when the mime type is unknown.
 *
 * @param {string} mimeType - Lowercase mime type, e.g. "application/zip".
 * @returns {string|null} A FontAwesome icon class or null.
 */
function mimeIconClass(mimeType) {
  const [mimeMain, mimeSub = ""] = mimeType.split("/");

  if (mimeMain === "image") {return "fa-file-image";}
  if (mimeMain === "audio") {return "fa-file-audio";}
  if (mimeMain === "video") {return "fa-file-video";}
  if (mimeMain === "text") {return "fa-file-lines";}

  if (mimeMain === "application") {
    if (mimeSub === "pdf") {return "fa-file-pdf";}
    if (ARCHIVE_MIME_PARTS.some((part) => mimeSub.includes(part))) {return "fa-file-zipper";}
    if (mimeSub.includes("msword") || mimeSub.includes("wordprocessingml")) {return "fa-file-word";}
    if (mimeSub.includes("msexcel") || mimeSub.includes("spreadsheetml")) {return "fa-file-excel";}
    if (mimeSub.includes("mspowerpoint") || mimeSub.includes("presentationml")) {return "fa-file-powerpoint";}
    if (mimeSub === "csv") {return "fa-file-csv";}
    if (mimeSub.includes("json") || mimeSub.includes("xml") || mimeSub.includes("javascript")) {
      return "fa-file-code";
    }
  }
  return null;
}

/**
 * Icon class derived from the file extension, or null when unknown.
 *
 * @param {string} name - The file name.
 * @returns {string|null} A FontAwesome icon class or null.
 */
function extensionIconClass(name) {
  const dotIndex = name.lastIndexOf(".");
  const extension = dotIndex > 0 ? name.slice(dotIndex + 1).toLowerCase() : "";
  return EXTENSION_ICON_CLASSES[extension] || null;
}

/**
 * Returns the FontAwesome icon class for an FsNode-like object.
 *
 * @param {{type: string, mime_type?: string, name?: string}} fsNode - The node to iconize.
 * @returns {string} A FontAwesome icon class (e.g. "fa-file-zipper").
 */
export function getFsNodeIconClass(fsNode) {
  // A shared folder link looks like a folder but gets its own icon so the
  // user can tell it apart from a real directory.
  if (fsNode.type === "symlink") {
    return "fa-folder-tree";
  }
  if (fsNode.type === "directory") {
    return "fa-folder";
  }

  const mimeType = String(fsNode.mime_type || "").toLowerCase();
  return mimeIconClass(mimeType)
    || extensionIconClass(fsNode.name)
    || "fa-file";
}
