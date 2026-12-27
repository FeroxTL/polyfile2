import m from "mithril";
import {navigateFsNode} from "@polyfile/core/components/FsNodeItemView";
import {isViewerMedia} from "@polyfile/core/utils/mediaTypes";
import {clearImageUrl, readImageUrl} from "@polyfile/core/utils/imageViewerUrl";
import {normalizePath} from "@polyfile/core/utils/urls";
import {setOnModalOpen} from "@polyfile/core/ui-kit/modal";
import {API_V1_FSNODE, API_V1_FSNODE_BY_ID} from "./constants/endpoints";
import {DashboardFsNodeList} from "./services/DashboardFsNodeList";
import {collapseFinishedQueues} from "./services/queueStack";

// The dashboard owns the upload/copy/move queues; collapse them whenever a
// modal opens. Registered here because core must not know app services.
setOnModalOpen(collapseFinishedQueues);

/**
 * Open the file a deep-linked `?image=<uuid>` URL points at.
 *
 * The param is honoured only while it still names the URL's current file and
 * the listing holds it: a stale, foreign or unlisted UUID drops the param
 * instead of re-triggering a failed restore on every render.
 *
 * @param {string} imageNodeId - Node id from the `image` query param.
 * @returns {void}
 */
const openDeepLinkedImage = (imageNodeId) => {
  if (readImageUrl() !== imageNodeId) {
    // Navigation already moved the URL while the listing was loading.
    return;
  }
  const fsNode = DashboardFsNodeList.elements.find((item) => item.id === imageNodeId);
  if (fsNode?.type === "file" && isViewerMedia(fsNode)) {
    navigateFsNode(fsNode, null, DashboardFsNodeList, null);
  } else {
    clearImageUrl();
  }
};

/**
 * Load the list data for a `/files` route.
 *
 * The route URL stays path-based, but the data is fetched by UUID whenever we
 * already know it: from a pending double click preload or from the
 * `initial-fs-node` data embedded into the initial HTML document. The path
 * lookup is the fallback (full page reload, breadcrumb links, deep links).
 *
 * @param {string} path - Path from the route arguments.
 * @param {{path: string, node_id: string|null}|null} [initialFsNode] - Node data
 *   embedded by the server for the initial document load. Pass it only on the
 *   first match.
 * @param {string|null} [imageNodeId] - Node id of the `?image=` query param:
 *   the file the viewer should reopen for a deep link.
 * @returns {void}
 */
export const loadDashboardRoute = (path, initialFsNode = null, imageNodeId = null) => {
  if (DashboardFsNodeList.consumePendingPath(path)) {
    return;
  }

  // Shortcut: any navigation request collapses finished queues, including a
  // re-click on the current folder; compare paths here if that gets noisy
  collapseFinishedQueues();

  const normalizedPath = normalizePath(path);
  // A popstate re-resolves the route on every history step; reloading an
  // already listed folder would flicker and drop the selection. Browser Back
  // from the image viewer is exactly such a re-resolution.
  const isAlreadyLoaded = DashboardFsNodeList.loadedRoutePath === normalizedPath;

  let loadPromise = null;
  if (!isAlreadyLoaded) {
    DashboardFsNodeList.loadedRoutePath = normalizedPath;
    if (
      initialFsNode?.node_id
      && normalizePath(initialFsNode.path) === normalizedPath
    ) {
      loadPromise = DashboardFsNodeList.load(
        m.buildPathname(API_V1_FSNODE_BY_ID, { id: initialFsNode.node_id }),
        {},
      );
    } else {
      loadPromise = DashboardFsNodeList.load(API_V1_FSNODE, { path });
    }
  }

  if (!imageNodeId) {
    return;
  }
  if (loadPromise) {
    // The callback takes the param, not the promise's resolved value.
    loadPromise.then(() => openDeepLinkedImage(imageNodeId));
  } else {
    openDeepLinkedImage(imageNodeId);
  }
};
