// Bootstrap is already imported in "vendor" css
import m from "mithril";
import { FILES_DASHBOARD_URL } from "./constants/endpoints";
import { showModal } from "@polyfile/core/ui-kit/modal";
import { CopyFsNodeModal } from "./modals/CopyFsNodeModal";
import { MoveFsNodeModal } from "./modals/MoveFsNodeModal";
import { RemoveFsNodeModalComponent } from "./modals/RemoveFsNodeModal";
import { RenameFsNodeModal } from "./modals/RenameFsNodeModal";
import { ShareDirectoryModal } from "./modals/ShareDirectoryModal";
import { DashboardFsNodeList } from "./services/DashboardFsNodeList";
import { installDashboardShortcuts } from "./services/DashboardShortcuts";
import { DashboardFsNodeListView } from "./components/DashboardFsNodeListView";
import { DashboardFsNodeActionbarView } from "./components/DashboardFsNodeActionbarView";
import { FileViewModeControl } from "./components/FileViewModeControl";
import { DashboardShell } from "./components/DashboardShell";
import { ArchiveDownloadModal } from "@polyfile/core/components/ArchiveDownloadModal";
import { FsNodeHeaderView } from "@polyfile/core/components/FsNodeHeaderView";
import { FolderDownloadButton } from "@polyfile/core/components/FolderDownloadButton";
import { FsNodeItemView } from "@polyfile/core/components/FsNodeItemView";
import { joinPath, normalizePath } from "@polyfile/core/utils/urls";
import { loadFileViewMode } from "./utils/fileViewMode";

const openShareModal = (fsNode) => {
  showModal(ShareDirectoryModal, {
    share: fsNode.share,
    nodeId: fsNode.id,
    type: fsNode.type,
    defaultTab: fsNode.share ? null : "users",
    onUpdate: (shareData) => {
      fsNode.share = shareData;
    },
  });
};

const openRenameModal = (fsNode) => {
  showModal(RenameFsNodeModal, { fsNode });
};

const openMoveModal = (selectedList = null) => {
  showModal(MoveFsNodeModal, {
    selectedList: selectedList || DashboardFsNodeList.getSelected(),
  });
};

const openCopyModal = (selectedList = null) => {
  showModal(CopyFsNodeModal, {
    selectedList: selectedList || DashboardFsNodeList.getSelected(),
  });
};

const openArchiveDownloadModal = (fsNode) => {
  showModal(ArchiveDownloadModal, {
    downloadUrl: fsNode.download_url,
    name: fsNode.name,
  });
};

/**
 * Open the remove dialog, pre-checking the permanent flag for Shift+Delete
 * and Shift+click on the action bar's Remove button.
 */
const openRemoveModal = (permanent = false) => {
  showModal(RemoveFsNodeModalComponent, { permanent });
};

/**
 * Preload a known directory by UUID so the route handler skips the path lookup.
 */
const preloadPath = (fsNode, targetPath) => {
  if (fsNode?.id) {
    DashboardFsNodeList.loadByNodeId(fsNode.id, normalizePath(targetPath));
  }
};

const dashboardNavigationHandler = (path, name, fsNode) => {
  const targetPath = normalizePath(joinPath(path, name));
  preloadPath(fsNode, targetPath);
  m.route.set(FILES_DASHBOARD_URL, {
    path: targetPath
  });
};

const dashboardBreadcrumbHandler = (fsNode, path) => preloadPath(fsNode, path);

/**
 * Open a row: files in the image viewer, directories by route. Reuses the
 * row's own navigation so both paths stay identical.
 */
const activateFsNode = (fsNode) => {
  FsNodeItemView.navigate(fsNode, null, DashboardFsNodeList, dashboardNavigationHandler);
};

/**
 * Navigate to the parent directory, mirroring a breadcrumb click.
 */
const navigateToParent = () => {
  const { ancestors } = DashboardFsNodeList;
  const parent = ancestors.length > 0 ? ancestors[ancestors.length - 1] : null;
  if (!parent) {
    return;
  }
  const parentPath = normalizePath(`/${DashboardFsNodeList.pathSegments.slice(0, -1).join("/")}`);
  preloadPath(parent, parentPath);
  m.route.set(FILES_DASHBOARD_URL, { path: parentPath });
};

const DashboardView = {
  oncreate(vnode) {
    vnode.state.unsubscribeShortcuts = installDashboardShortcuts({
      list: DashboardFsNodeList,
      openRemove: openRemoveModal,
      onActivate: activateFsNode,
      onNavigateUp: navigateToParent,
    });
  },

  onremove(vnode) {
    if (vnode.state.unsubscribeShortcuts) {
      vnode.state.unsubscribeShortcuts();
    }
  },

  view() {
    const selectedList = DashboardFsNodeList.getSelected();

    return m(DashboardShell, [
      m(FsNodeHeaderView, {
        FsNodeList: DashboardFsNodeList,
        getPublicUrl: (path) => m.buildPathname(FILES_DASHBOARD_URL, {
          path: joinPath("/", path),
        }),
        onNavigate: dashboardBreadcrumbHandler,
        actions: m(FolderDownloadButton, {
          fsNode: DashboardFsNodeList.current,
          onDownload: openArchiveDownloadModal,
        }),
        actionbar: selectedList.length > 0
          ? m(DashboardFsNodeActionbarView, {
            selectedList,
            // UX hints from the server-computed access of the current folder;
            // the backend stays the real gate.
            canWrite: DashboardFsNodeList.canWrite,
            shareAllowed: !["viewer", "editor"].includes(
              DashboardFsNodeList.current?.access?.role,
            ),
            onClose: () => DashboardFsNodeList.clearSelection(),
            onShare: openShareModal,
            onRename: openRenameModal,
            onMove: openMoveModal,
            onCopy: openCopyModal,
            onRemove: openRemoveModal,
            onDownload: openArchiveDownloadModal,
          })
          : null,
      }),

      m(DashboardFsNodeListView, {
        fsnodeList: DashboardFsNodeList,
        header: m("h4.mb-3", "Files & Directories"),
        navigationHandler: dashboardNavigationHandler,
        onShareClick: openShareModal,
        viewMode: loadFileViewMode(),
        sortControlTrailing: m(FileViewModeControl),
      }),
    ]);
  },
};

// Export the components for use in tests and Mithril's mount function
export {
  DashboardView,
  activateFsNode,
  dashboardNavigationHandler,
  dashboardBreadcrumbHandler,
  navigateToParent,
  openMoveModal,
  openCopyModal,
  openRemoveModal,
};
