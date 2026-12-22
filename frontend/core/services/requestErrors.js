const HTTP_CONFLICT = 409;
const HTTP_SERVER_ERROR = 500;

const normalizeDetail = (detail) => {
  if (Array.isArray(detail)) {
    return detail.join("; ");
  }
  if (detail && typeof detail === "object") {
    return Object.values(detail).flat().join("; ");
  }
  return typeof detail === "string" ? detail : "";
};

/**
 * Convert an m.request rejection into the flat shape used by the queue UIs.
 *
 * Applied once inside apiRequest so callers receive normalized rejections
 * without parsing them again; the fields the shared monitor reads are all
 * derived here from the server's snake_case error envelope.
 *
 * @param {Error|null} error - Rejection value from m.request.
 * @returns {Object} Normalized queue error.
 */
export const parseRequestError = (error) => {
  const response = error?.response || {};
  const code = typeof error?.code === "number" ? error.code : 0;
  const errorId = response.error_id || "";
  const existingType = response.existing_type || null;
  const numeric = (value) => (typeof value === "number" ? value : null);

  return {
    code,
    errorId,
    detail: normalizeDetail(response.detail ?? response.message),
    existingNodeId: response.existing_node_id || null,
    existingType,
    // Server-computed free sibling name; only the database knows all of them.
    suggestedName: response.suggested_name || null,
    retryable: code === 0 || code >= HTTP_SERVER_ERROR
      || errorId === "TooManyConcurrentUploads",
    isConflict: errorId === "FsNodeExistsError" || code === HTTP_CONFLICT,
    // Quota error context (QuotaExceeded/FileTooLarge), null otherwise.
    dimension: response.dimension || null,
    limit: numeric(response.limit),
    used: numeric(response.used),
    remaining: numeric(response.remaining),
  };
};
