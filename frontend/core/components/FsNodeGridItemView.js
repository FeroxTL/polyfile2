import m from "mithril";
import {validateAttributes} from "@polyfile/core/utils/validation";
import {focusCursorRow, FsNodeThumbnail, navigateFsNode} from "./FsNodeItemView";

/**
 * Mithril component rendering one filesystem node as a grid tile:
 * icon or preview on top, name underneath.
 *
 * Selection, roving tabindex and keyboard focus behave exactly like the list
 * row (`FsNodeItemView`); the visual mode only changes the container and the
 * layout of a single item.
 */
const FsNodeGridItemView = {
  oncreate(vnode) {
    validateAttributes(vnode.attrs, ["fsnodeList", "fsNode"]);
    focusCursorRow(vnode);
  },

  onupdate(vnode) {
    focusCursorRow(vnode);
  },

  view(vnode) {
    const {
      navigationHandler,
      fsnodeList,
      fsNode,
      onUrlsExpired,
    } = vnode.attrs;
    const isCursorRow = fsnodeList.cursorId === fsNode.id;
    // Roving tabindex: exactly one tile is tabbable.
    // Without a cursor the first tile takes the tab stop so the grid stays reachable by keyboard.
    const isDefaultRow = fsnodeList.cursorId === null && fsnodeList.elements[0] === fsNode;

    return m("div.fsnode-grid-item.text-center.user-select-none", {
      role: "option",
      class: fsNode.selected ? "active" : null,
      "aria-selected": fsNode.selected ? "true" : "false",
      tabindex: isCursorRow || isDefaultRow ? "0" : "-1",
      title: fsNode.name,
      onclick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        // Cmd on macOS is the primary multi-select modifier; Ctrl normally opens the context menu there.
        fsnodeList.selectFsNode(fsNode, {
          additive: e.ctrlKey || e.metaKey,
          range: e.shiftKey,
        });
      },
      ondblclick: (e) => navigateFsNode(fsNode, e, fsnodeList, navigationHandler, onUrlsExpired),
    }, [
      m("span.fsnode-icon.fsnode-grid-icon", m(FsNodeThumbnail, {fsNode})),
      m("div.fsnode-grid-label.text-truncate", fsNode.name),
    ])
  }
};

export { FsNodeGridItemView };
