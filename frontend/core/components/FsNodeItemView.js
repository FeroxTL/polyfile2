import m from "mithril";
import { showModal } from "../ui-kit/modal";
import { ImageViewerModal } from "./ImageViewerModal";
import {validateAttributes} from "@polyfile/core/utils/validation";
import {getFsNodeIconClass} from "@polyfile/core/utils/fileIcons";
import {PREVIEW_RETRY_DELAYS_MS, withPreviewAttempt} from "../utils/previewRetry";
import {EDITOR_MAX_FILE_SIZE, isPdf, isTextFile, isViewerMedia} from "../utils/mediaTypes";

/**
 * Focus the row when the service asked for it (arrow key navigation).
 *
 * The flag is consumed by whichever render sees it, so plain selection
 * changes never steal focus while cursor moves do.
 */
export const focusCursorRow = (vnode) => {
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

export const FsNodeThumbnail = {
  view(vnode) {
    const { fsNode } = vnode.attrs;
    const thumbUrl = fsNode.preview_urls && fsNode.preview_urls.thumb;
    const { state } = vnode;
    if (state.failed || !thumbUrl) {
      return m("i.h4 mb-0 fa", {class: getFsNodeIconClass(fsNode)});
    }
    const attempt = state.attempt || 0;
    return m("img.fsnode-thumb", {
      src: withPreviewAttempt(thumbUrl, attempt),
      loading: "lazy",
      alt: "",
      onerror: () => {
        // A preview may still be generating (423); retry with growing delays.
        if (attempt >= PREVIEW_RETRY_DELAYS_MS.length) {
          state.failed = true;
          m.redraw();
          return;
        }
        if (state.timer) {
          clearTimeout(state.timer);
        }
        state.timer = setTimeout(() => {
          state.timer = null;
          state.attempt = attempt + 1;
          m.redraw();
        }, PREVIEW_RETRY_DELAYS_MS[attempt]);
      },
    });
  },

  onremove(vnode) {
    if (vnode.state.timer) {
      clearTimeout(vnode.state.timer);
      vnode.state.timer = null;
    }
  },
};

/**
 * Open a file: images and videos in the viewer, PDFs in a new tab, or
 * navigate into a directory.
 *
 * Shared by the list row and the grid tile; page subclasses may override
 * the row's `navigate` method instead.
 *
 * @param {Object} fsNode - The node to act on.
 * @param {Event|null} event - Click event, when present.
 * @param {Object} fsnodeList - Listing service.
 * @param {Function|null} navigationHandler - Directory navigation callback.
 * @param {Function|undefined} [onUrlsExpired] - Refetches the listing when a
 *   signed share URL expires mid-session; the viewer resumes with fresh URLs.
 * @returns {void}
 */
export const navigateFsNode = (fsNode, event, fsnodeList, navigationHandler, onUrlsExpired) => {
  if (fsNode.type === "file") {
    if (isPdf(fsNode) && fsNode.download_url) {
      // The browser's PDF viewer renders the download URL inline; share
      // links are signed, so the URL works in public shares too.
      window.open(fsNode.download_url);
    } else if (
      // Only the dashboard opts in (`openInEditor` on the list service);
      // public shares keep the viewer card for text files.
      fsnodeList.openInEditor
      && isTextFile(fsNode)
      && (fsNode.size ?? 0) <= EDITOR_MAX_FILE_SIZE
    ) {
      window.open(`/editor/${fsNode.id}/`);
    } else {
      // The carousel holds viewer media only; an unviewable clicked file
      // stays as the "Preview is not available" card. Missing from the
      // listing (stale row after a refresh) it is forced in, or the
      // viewer's oninit would fail to find `currentImg`.
      const items = fsnodeList.elements.filter(
        (item) => item.type === "file" && (isViewerMedia(item) || item === fsNode),
      );
      if (!items.includes(fsNode)) {
        items.unshift(fsNode);
      }
      showModal(ImageViewerModal, { currentImg: fsNode, items, onUrlsExpired });
    }
  } else if (navigationHandler) {
    navigationHandler(fsnodeList.path, fsNode.name, fsNode);
  }
  if (event) {
    event.preventDefault();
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
  navigate(fsNode, event, fsnodeList, navigationHandler, onUrlsExpired) {
    navigateFsNode(fsNode, event, fsnodeList, navigationHandler, onUrlsExpired);
  },

  view(vnode) {
    const {
      navigationHandler,
      fsnodeList,
      fsNode,
      renderLeadingActions,
      renderActions,
      onUrlsExpired,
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
          ondblclick: (e) => this.navigate(fsNode, e, fsnodeList, navigationHandler, onUrlsExpired),
        }, [
          m("span.fsnode-icon", m(FsNodeThumbnail, {fsNode})),
          // The row is a flex container: min-width: 0 lets the name span
          // shrink below its content width, so long names clip with an
          // ellipsis instead of wrapping the row over several lines.
          m("span.flex-grow-1.ms-2.text-truncate", {
            title: fsNode.name,
            style: "min-width: 0;",
          }, fsNode.name),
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

export { FsNodeItemView };
