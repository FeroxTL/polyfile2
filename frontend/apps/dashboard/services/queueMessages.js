// Complete user-facing phrases for the shared task monitor (uploads, copies, moves).
// Every key resolves to a full sentence or status/action label — never a fragment
// that the call site concatenates, so translations can drop placeholders in whole.
// `message(kind, key)` returns a string; values may also be functions taking a
// params object ({name}, {size}, ...).

import { formatBytes } from "@polyfile/core/utils/format";

const BASE_KEYS = [
  "idle",
  "working",
  "stopped",
  "done",
  "failed",
  "cancel_all",
  "skip_item",
  "retry_item",
  "upload_as_item",
  "upload_item",
  "menu_actions",
  "quota_link",
  "progress_unit",
  "error_network",
  "error_default",
  "error_conflict_file",
  "error_conflict_directory",
  "error_too_large",
  "error_quota_exceeded",
];

const errorMessages = (verb) => ({
  error_network: ({ name }) => `Could not ${verb} "${name}". Check your connection.`,
  error_default: ({ name }) => `Could not ${verb} "${name}".`,
  error_conflict_file: ({ name }) => `File "${name}" already exists in this folder.`,
  error_conflict_directory: ({ name }) => `A directory named "${name}" already exists in this folder.`,
  error_too_large: ({ name, size, limit }) => (
    `"${name}" is ${formatBytes(size)}, above the ${formatBytes(limit)} per-file limit.`
  ),
  error_quota_exceeded: ({ detail, used, limit, remaining, dimension }) => {
    const format = dimension === "bytes" ? formatBytes : String;
    const usedText = format(used);
    const limitText = format(limit);
    const remainingText = remaining !== null && remaining > 0
      ? ` (${format(remaining)} left)`
      : "";
    return `${detail} — using ${usedText} of ${limitText}${remainingText}.`;
  },
});

const base = (kind, verb, unit) => ({
  cancel_all: `Cancel all ${verb}`,
  // "Don't upload" is the upload-specific phrasing; copies and moves say
  // "Skip" because their queues have no upload semantics.
  skip_item: kind === "upload" ? "Don't upload" : "Skip",
  retry_item: "Retry",
  replace_item: "Replace",
  // Only the upload monitor renders these; copies and moves resolve nothing here.
  upload_as_item: "Upload as…",
  upload_item: "Upload",
  quota_link: "Free up space",
  progress_unit: unit,
});

const UPLOAD = {
  ...base("upload", "uploads", "files"),
  idle: "No uploads",
  working: "Uploading",
  stopped: "Upload stopped",
  done: "Upload complete",
  failed: "Upload failed",
  menu_actions: "Upload actions",
  ...errorMessages("upload"),
};

const COPY = {
  ...base("copy", "copies", "items"),
  idle: "No copies",
  working: "Copying",
  stopped: "Copy stopped",
  done: "Copy complete",
  failed: "Copy failed",
  menu_actions: "Copy actions",
  ...errorMessages("copy"),
};

const MOVE = {
  ...base("move", "moves", "items"),
  idle: "No moves",
  working: "Moving",
  stopped: "Move stopped",
  done: "Move complete",
  failed: "Move failed",
  menu_actions: "Move actions",
  ...errorMessages("move"),
};

const CATALOG = { upload: UPLOAD, copy: COPY, move: MOVE };

/** Keys every queue kind must define; the completeness test relies on this list. */
export const MESSAGE_KEYS = BASE_KEYS;

/**
 * Resolve a monitor message for the given queue kind.
 *
 * @param {"upload" | "copy" | "move"} kind - Queue kind owning the catalog entry.
 * @param {string} key - Message key, e.g. `"working"` or `"error_network"`.
 * @param {Object} [params] - Placeholder values for interpolated keys.
 * @returns {string|function(Object): string} Resolved phrase or placeholder function.
 */
export const message = (kind, key, params) => {
  const catalog = CATALOG[kind];
  if (!catalog) {
    throw new Error(`Unknown queue kind "${kind}" in monitor messages.`);
  }
  const entry = catalog[key];
  // Entries are strings or functions, never falsy; `!entry` also satisfies
  // no-undefined.
  if (!entry) {
    throw new Error(`Missing monitor message key "${key}" for kind "${kind}".`);
  }
  return typeof entry === "function" ? entry(params || {}) : entry;
};

/**
 * Convenience wrapper: resolve and call a message that takes params.
 *
 * @param {"upload" | "copy" | "move"} kind - Queue kind.
 * @param {string} key - Message key.
 * @param {Object} [params] - Placeholder values.
 * @returns {string} Resolved sentence.
 */
export const resolveMessage = (kind, key, params) => {
  const value = message(kind, key, params);
  return typeof value === "function" ? value(params || {}) : value;
};

/** Resolve a plain string message (status/action labels). */
export const getStatusMessage = (kind, status) => resolveMessage(kind, status);
