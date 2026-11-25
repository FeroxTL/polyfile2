import m from "mithril";
import {showModal} from "../../apps/dashboard/bootstrap/modal";
import ImageViewerModal from "../../apps/dashboard/image_viewer";
import {validateAttributes} from "@polyfile/core/utils/validation";
import {getFsNodeIconClass} from "@polyfile/core/utils/fileIcons";

/**
 * Focus the row when the service asked for it (arrow key navigation).
 *
 * The flag is consumed by whichever render sees it, so plain selection
 * changes never steal focus while cursor moves do.
 */
const focusCursorRow = (vnode) => {
  const { fsNode, fsnodeList } = vnode.attrs;
  if (
    typeof document === "undefined"
    || !fsnodeList.cursorFocusPending
    || fsnodeList.cursorId !== fsNode.id
  ) {
    return;
  }
  fsnodeList.cursorFocusPending = false;
  if (document.activeElement !== vnode.dom) {
    vnode.dom.focus();
  }
};

const FsNodeThumbnail = {
  view(vnode) {
    const { fsNode } = vnode.attrs;
    const thumbUrl = fsNode.preview_urls && fsNode.preview_urls.thumb;
    if (vnode.state.failed || !thumbUrl) {
      return m("i.h4 mb-0 fa", {class: getFsNodeIconClass(fsNode)});
    }
    return m("img.fsnode-thumb", {
      src: thumbUrl,
      loading: "lazy",
      alt: "",
      onerror: () => {
        // The preview may be missing or expired: fall back to the type icon.
        vnode.state.failed = true;
      },
    });
  }
};

const FsNodeItemView = {
  oncreate(vnode) {
    validateAttributes(vnode.attrs, ["fsnodeList", "fsNode"]);
    focusCursorRow(vnode);
  },

  onupdate(vnode) {
    focusCursorRow(vnode);
  },

  // `event` may be null for programmatic activation (keyboard shortcuts).
  navigate(fsNode, event, fsnodeList, navigationHandler) {
    if (fsNode.type === "file") {
      showModal(ImageViewerModal, {
        currentImg: fsNode,
        items: fsnodeList.elements.filter(item => item.type === "file")
      });
    } else if (navigationHandler) {
      navigationHandler(fsnodeList.path, fsNode.name, fsNode);
    }
    if (event) {
      event.preventDefault();
    }
  },

  view(vnode) {
    const {
      navigationHandler,
      fsnodeList,
      fsNode,
      renderLeadingActions,
      renderActions,
    } = vnode.attrs;
    const isCursorRow = fsnodeList.cursorId === fsNode.id;
    // Roving tabindex: exactly one row is tabbable.
    // Without a cursor the first row takes the tab stop so the list stays reachable by keyboard.
    const isDefaultRow = fsnodeList.cursorId === null && fsnodeList.elements[0] === fsNode;

    return (
      m("li.list-group-item list-group-item-action list-group-item-light py-3 d-flex justify-content-between", {
          role: "option",
          class: fsNode.selected ? "active" : null,
          "aria-selected": fsNode.selected ? "true" : "false",
          tabindex: isCursorRow || isDefaultRow ? "0" : "-1",
          onclick: (e) => {
            e.preventDefault();
            e.stopPropagation();
            // Cmd on macOS is the primary multi-select modifier; Ctrl normally opens the context menu there.
            fsnodeList.selectFsNode(fsNode, {
              additive: e.ctrlKey || e.metaKey,
              range: e.shiftKey,
            });
          },
          ondblclick: (e) => this.navigate(fsNode, e, fsnodeList, navigationHandler),
        }, [
          m("span.fsnode-icon", m(FsNodeThumbnail, {fsNode})),
          m("span.flex-grow-1 ms-2", fsNode.name),
          m(".d-flex.align-items-center", [
            m("span.d-none d-sm-block", fsNode.type),
            renderLeadingActions && renderLeadingActions(fsNode),
            renderActions && renderActions(fsNode),
          ]),
        ]
      )
    )
  }
};

export default FsNodeItemView;
