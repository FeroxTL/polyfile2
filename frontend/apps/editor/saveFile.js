import { apiRequest } from "@polyfile/core/services/apiRequest";
import { API_V1_FSNODE_TOUCH } from "./constants/endpoints";

// Mithril would JSON-serialize the body, but the upload endpoint streams
// raw bytes; mirror UploadManager's identity serializer.
const serializeBody = (value) => value;

/**
 * Replace a file's content in place (same UUID, shares and object key).
 *
 * Mirrors the dashboard upload flow: open a replace-upload session through
 * `touch`, then POST the bytes to the returned single-use upload URL.
 *
 * @param {Object} params
 * @param {string} params.name - Leaf file name (replace keeps the node).
 * @param {string|null} params.parentId - Node parent UUID (touch needs it).
 * @param {string} params.text - Full content as UTF-8 text.
 * @param {Function} [params.request] - Request function, apiRequest by default.
 * @returns {Promise<void>} Resolves when the upload completed.
 */
export const saveEditorFile = async ({ name, parentId, text, request = apiRequest }) => {
  const session = await request(API_V1_FSNODE_TOUCH, {
    method: "POST",
    body: { name, parent_id: parentId, replace: true },
  });

  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  await request(session.upload_url, {
    method: "POST",
    body: blob,
    serialize: serializeBody,
  });
};