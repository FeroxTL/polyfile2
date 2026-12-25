import m from "mithril";
import {ModalsAndBackdrop, showModal} from "@polyfile/core/ui-kit/modal";
import {ArchiveDownloadModal} from "@polyfile/core/components/ArchiveDownloadModal";
import {FsNodeListView} from "@polyfile/core/components/FsNodeListView";
import {FolderDownloadButton} from "@polyfile/core/components/FolderDownloadButton";
import {ShareFsNodeList} from "./services/shareFsNodeList";
import {SHARE_API_DETAIL_URL, SHARE_URL} from "./constants/endpoints";
import {FsNodeHeaderView} from "@polyfile/core/components/FsNodeHeaderView";
import {joinPath} from "@polyfile/core/utils/urls";
import {ShareFsNodeActionbarView} from "./components/ShareFsNodeActionbarView";

const openArchiveDownloadModal = (fsNode) => {
  showModal(ArchiveDownloadModal, {
    downloadUrl: fsNode.download_url,
    name: fsNode.name,
  });
};

export const loadData = (attrs) => (
  ShareFsNodeList.load(m.buildPathname(SHARE_API_DETAIL_URL, {
    share_token: attrs.share_token,
    path: attrs.path,
  }))
);

export const ShareDetailView = {
  view(vnode) {
    const selectedList = ShareFsNodeList.elements.filter((item) => item.selected);
    const navigationHandler = (path, name) => {
      m.route.set(
        SHARE_URL, {
          share_token: m.route.param("share_token"),
          path: joinPath(path, name).replace(/^\/+/u, ""),
        },
      );
    };

    return m("div.flex-grow-1 vh-100 overflow-y-auto.bg-body", [
      m(".container-fluid mt-3", [
        m("h1.h2 border-bottom", ShareFsNodeList.current?.name),
        m(FsNodeHeaderView, {
          FsNodeList: ShareFsNodeList,
          getPublicUrl: (path) => m.buildPathname(SHARE_URL, {
            share_token: m.route.param("share_token"),
            path: path.replace(/^\/+/u, ""),
          }),
          actions: m(FolderDownloadButton, {
            fsNode: ShareFsNodeList.current,
            onDownload: openArchiveDownloadModal,
          }),
          actionbar: selectedList.length > 0
            ? m(ShareFsNodeActionbarView, {
              selectedList,
              onClose: () => ShareFsNodeList.selectFsNode(),
              onDownload: openArchiveDownloadModal,
            })
            : null,
        }),
        m(FsNodeListView, {
          fsnodeList: ShareFsNodeList,
          onRetry: () => {loadData(vnode.attrs)},
          // Signed share URLs expire mid-session: the viewer refetches this
          // listing once and resumes playback with the fresh URLs.
          onUrlsExpired: () => loadData(vnode.attrs).then(() => ShareFsNodeList.elements),
          navigationHandler
        }),
      ]),

      // Modals
      m(ModalsAndBackdrop),
    ]);
  }
}
