import m from "mithril";
import {normalizePath} from "@polyfile/core/utils/urls";
import {setOnModalOpen} from "@polyfile/core/ui-kit/modal";
import {API_V1_FSNODE, API_V1_FSNODE_BY_ID} from "./constants/endpoints";
import {DashboardFsNodeList} from "./services/DashboardFsNodeList";
import {collapseFinishedQueues} from "./services/queueStack";

// The dashboard owns the upload/copy/move queues; collapse them whenever a
// modal opens. Registered here because core must not know app services.
setOnModalOpen(collapseFinishedQueues);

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
 * @returns {void}
 */
export const loadDashboardRoute = (path, initialFsNode = null) => {
  if (DashboardFsNodeList.consumePendingPath(path)) {
    return;
  }

  // Shortcut: any navigation request collapses finished queues, including a
  // re-click on the current folder; compare paths here if that gets noisy
  collapseFinishedQueues();

  if (
    initialFsNode?.node_id
    && normalizePath(initialFsNode.path) === normalizePath(path)
  ) {
    DashboardFsNodeList.load(
      m.buildPathname(API_V1_FSNODE_BY_ID, { id: initialFsNode.node_id }),
      {},
    );
    return;
  }

  DashboardFsNodeList.load(API_V1_FSNODE, { path });
};
