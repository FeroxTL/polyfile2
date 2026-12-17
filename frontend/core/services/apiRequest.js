import m from "mithril";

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
 * `m.request` wrapper that attaches the CSRF token to unsafe requests.
 * Accepts both Mithril call forms: `apiRequest(url, options)` and
 * `apiRequest({ url, ... })`. Safe methods pass through unchanged, so an
 * anonymous page (no `csrftoken` cookie) is never blocked either.
 */
export const apiRequest = (urlOrConfig, options) => {
  const objectForm = typeof urlOrConfig === "object" && urlOrConfig !== null;
  const config = objectForm ? { ...urlOrConfig } : { ...(options || {}) };

  // Only our own same-origin API gets the token back; never leak it to
  // external hosts (e.g. future presigned storage URLs).
  const targetUrl = objectForm ? urlOrConfig.url : urlOrConfig;
  const isSameOriginApi = typeof targetUrl === "string" && targetUrl.startsWith("/");

  if (isSameOriginApi && UNSAFE_METHODS.includes(config.method) && !config.headers?.["X-CSRFToken"]) {
    const token = csrfToken();
    if (token) {
      config.headers = { ...config.headers, "X-CSRFToken": token };
    }
  }

  return objectForm ? m.request(config) : m.request(urlOrConfig, config);
};