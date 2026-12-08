import {
  FILES_DASHBOARD_URL,
  DEFAULT_ROOT_URL,
  SEARCH_DASHBOARD_URL,
  SETTINGS_SECURITY_DASHBOARD_URL,
  SHARING_DASHBOARD_FOLDERS_URL,
  SHARING_DASHBOARD_LINKS_URL,
  TRASH_DASHBOARD_URL,
} from "./constants/endpoints";
import { DashboardView } from "./dashboard";
import { loadDashboardRoute } from "./route";
import { SearchDashboardView } from "./views/SearchDashboardView";
import { SecuritySettingsDashboardView } from "./views/SecuritySettingsDashboardView";
import { SharingDashboardFoldersView } from "./views/SharingDashboardView";
import { SharesDashboardView } from "./views/SharesDashboardView";
import { TrashDashboardView } from "./views/TrashDashboardView";
import m from "mithril";

/**
 * Read the initial FsNode embedded by the server for this document load.
 *
 * @returns {{path: string, node_id: string|null}|null} Node data or null.
 */
const readInitialFsNode = () => {
  const element = document.getElementById("initial-fs-node");
  if (!element) {
    return null;
  }
  try {
    return JSON.parse(element.textContent);
  } catch {
    return null;
  }
};

// The server renders the initial node once; use it only for the first match.
let initialFsNode = readInitialFsNode();

// This behavior is supported by backend
m.route.prefix = "";

// Mount into a dedicated container instead of <body>: the server template
// leaves whitespace text nodes around the script tags, and an untracked node
// next to the mounted tree breaks Mithril's sibling-walk removal on route
// changes (the last node of the old page - e.g. a modal backdrop - would stay
// in the DOM forever).
const mountRoot = document.createElement("div");
document.body.appendChild(mountRoot);

m.route(mountRoot, DEFAULT_ROOT_URL, {
  [FILES_DASHBOARD_URL]: {
    onmatch: (args) => {
      loadDashboardRoute(args.path, initialFsNode);
      initialFsNode = null;
      return DashboardView;
    }
  },
  [SEARCH_DASHBOARD_URL]: SearchDashboardView,
  [SETTINGS_SECURITY_DASHBOARD_URL]: SecuritySettingsDashboardView,
  [SHARING_DASHBOARD_LINKS_URL]: SharesDashboardView,
  [SHARING_DASHBOARD_FOLDERS_URL]: SharingDashboardFoldersView,
  [TRASH_DASHBOARD_URL]: TrashDashboardView,
});
