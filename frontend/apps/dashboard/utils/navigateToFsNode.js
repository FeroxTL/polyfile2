import m from "mithril";

import { FsNodeList } from "@polyfile/core/services/FsNodeList";
import { DashboardFsNodeList } from "../services/DashboardFsNodeList";
import { API_V1_FSNODE_BY_ID, FILES_DASHBOARD_URL } from "../constants/endpoints";

/**
 * Return the parent directory path for a given node path.
 *
 * Root falls back to "/".
 */
const getParentPath = (path) => {
  const segments = String(path ?? "").split("/").filter(Boolean);
  segments.pop();
  return `/${segments.join("/")}`;
};

/**
 * Navigate the dashboard to a node by its UUID.
 *
 * Directories are opened directly and their listing is preloaded so the route
 * handler can reuse it. Files are opened in their parent directory.
 *
 * Mirrors the behaviour used in the public shares list.
 *
 * @param {{id: string, type: string}|null} node - FsNode to navigate to.
 * @returns {Promise<boolean>} True when navigation happened.
 */
export async function navigateToFsNode(node) {
  if (!node?.id) {
    return false;
  }

  if (node.type === "directory" || node.type === "symlink") {
    await DashboardFsNodeList.loadByNodeId(node.id);
    if (DashboardFsNodeList.has_error || DashboardFsNodeList.current === null) {
      return false;
    }
    const { path } = DashboardFsNodeList;
    DashboardFsNodeList.markPathPending(path);
    m.route.set(FILES_DASHBOARD_URL, { path });
    return true;
  }

  const list = new FsNodeList();
  await list.load(m.buildPathname(API_V1_FSNODE_BY_ID, { id: node.id }), {});
  if (list.has_error || list.current === null) {
    return false;
  }
  m.route.set(FILES_DASHBOARD_URL, { path: getParentPath(list.path) });
  return true;
}
