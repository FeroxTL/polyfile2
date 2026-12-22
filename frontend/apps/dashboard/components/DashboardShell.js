import m from "mithril";
import { DashboardSideBar } from "../sidebar";
import { ModalsAndBackdrop } from "@polyfile/core/ui-kit/modal";
import { UploadMonitorDocked } from "../modals/UploadMonitor";
import { DashboardMobileNavBarView } from "./DashboardMobileNavBarView";
import { Quota } from "../services/Quota";
import { UploadManager } from "../services/UploadManager";
import { CopyManager } from "../services/CopyManager";
import { MoveManager } from "../services/MoveManager";

const getActiveId = () => {
  const { pathname } = window.location;
  if (pathname.startsWith("/sharing")) {
    return "sharing";
  }
  return pathname.split("/")[1] || "files";
};

/**
 * Docked monitor panels.
 *
 * Uploads, copies and moves are separate queues with identical contracts, so
 * more than one panel can be open at once (a copy running while an upload
 * finishes). They share one fixed stack in the bottom-right corner instead of
 * overlapping.
 */
export const DockedMonitors = {
  view() {
    const panels = [];
    if (MoveManager.visible) {
      panels.push(m(UploadMonitorDocked, { manager: MoveManager }));
    }
    if (CopyManager.visible) {
      panels.push(m(UploadMonitorDocked, { manager: CopyManager }));
    }
    if (UploadManager.visible) {
      panels.push(m(UploadMonitorDocked));
    }
    if (panels.length === 0) {
      return null;
    }
    // No gap: the panels stack flush, and only the top one keeps its corners.
    return m(".upload-monitor-stack.d-none.d-md-flex.flex-column", panels);
  },
};

/**
 * Shared dashboard layout: sidebar, mobile navigation and modal host.
 */
export const DashboardShell = {
  oninit() {
    Quota.startAutoRefresh();
  },

  onremove() {
    Quota.stopAutoRefresh();
  },

  view(vnode) {
    const sidebarUrls = JSON.parse(document.getElementById("dashboard-urls").textContent);
    const activeId = vnode.attrs.activeId || getActiveId();

    return [
      m(".d-flex w-100", [
        m(DashboardSideBar, { activeId, items: sidebarUrls }),
        m(".flex-grow-1 vh-100 overflow-y-auto bg-body",
          m(".container-fluid", [
            m(DashboardMobileNavBarView, { activeId, items: sidebarUrls }),
            vnode.children,
          ])
        ),
      ]),
      m(DockedMonitors),
      m(ModalsAndBackdrop),
    ];
  },
};
