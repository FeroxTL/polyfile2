import m from "mithril";
import { parseRequestError } from "./requestErrors";

const UNSAFE_METHODS = ["POST", "PATCH", "PUT", "DELETE"];

/**
 * The session cookie is the browser's credential, so Django checks a CSRF
 * token on every unsafe method. `@ensure_csrf_cookie` seeds it as the
 * `csrftoken` cookie when the SPA shell is served; echo it back here.
 */
const csrfToken = () => {
  // Unit tests run in a node environment without a DOM; only real browsers have it.
  if (typeof document === "undefined") {
    return null;
  }
  const match = document.cookie.match(/(?:^|;\s*)csrftoken=(?<token>[^;]+)/u);
  return match ? match.groups.token : null;
};

/**
 * `m.request` wrapper that attaches the CSRF token to unsafe requests and
 * normalizes rejections into the flat queue-error shape (see `requestErrors`).
 * Safe methods pass through unchanged, so an anonymous page (no `csrftoken`
 * cookie) is never blocked either.
 */
export const apiRequest = (url, options) => {
  const config = { ...(options || {}) };

  // Only our own same-origin API gets the token back; never leak it to
  // external hosts (e.g. future presigned storage URLs).
  const isSameOriginApi = typeof url === "string" && url.startsWith("/");

  if (isSameOriginApi && UNSAFE_METHODS.includes(config.method) && !config.headers?.["X-CSRFToken"]) {
    const token = csrfToken();
    if (token) {
      config.headers = { ...config.headers, "X-CSRFToken": token };
    }
  }

  // Queue-shaped fields are attached onto the original rejection so existing
  // `.catch` handlers that read raw fields keep working. `Object.assign` is
  // used instead of a spread because Error.message is non-enumerable and a
  // copy would silently drop it.
  return m.request(url, config).catch((error) => {
    if (error && typeof error === "object") {
      Object.assign(error, parseRequestError(error));
    }
    return Promise.reject(error);
  });
};
