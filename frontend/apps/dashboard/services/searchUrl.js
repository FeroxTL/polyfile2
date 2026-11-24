import {
  SORT_FIELDS,
  SORT_ORDERS,
} from "../constants/search";

/**
 * Read search state from the current URL query string.
 *
 * @returns {Object} The parsed state.
 */
export const readUrlParams = () => {
  const urlParams = new URLSearchParams(window.location.search);

  return {
    query: urlParams.get("q") || "",
    nodeType: urlParams.get("type") || null,
    mimeGroup: urlParams.get("mime_group") || null,
    modifiedPreset: urlParams.get("modified") || null,
    modifiedAfter: urlParams.get("modified_after") || null,
    modifiedBefore: urlParams.get("modified_before") || null,
    sort: urlParams.get("sort") || SORT_FIELDS.NAME,
    order: urlParams.get("order") || SORT_ORDERS.ASC,
  };
};

/**
 * Apply parsed URL params to a service instance.
 *
 * @param {SearchFsNodeListService} service - The search service.
 * @param {Object} urlParams - Params from `readUrlParams()`.
 * @returns {void}
 */
export const setFromUrlParams = (service, urlParams) => {
  service.query = urlParams.query;
  service.nodeType = urlParams.nodeType;
  service.mimeGroup = urlParams.mimeGroup;
  service.modifiedPreset = urlParams.modifiedPreset;
  service.modifiedAfter = urlParams.modifiedAfter;
  service.modifiedBefore = urlParams.modifiedBefore;
  service.sort = urlParams.sort;
  service.order = urlParams.order;
};

/**
 * Push the current service state to the URL query string without reloading.
 *
 * @param {SearchFsNodeListService} service - The search service.
 * @returns {void}
 */
export const updateUrl = (service) => {
  const params = service.buildParams();
  const urlParams = new URLSearchParams();

  Object.entries(params).forEach(([key, value]) => {
    if (value !== null && typeof value !== "undefined" && value !== "") {
      urlParams.set(key, value);
    }
  });

  const queryString = urlParams.toString();
  const newUrl = queryString
    ? `${window.location.pathname}?${queryString}`
    : window.location.pathname;

  window.history.replaceState({}, "", newUrl);
};
