import m from "mithril";

import { getFsNodeIconClass } from "@polyfile/core/utils/fileIcons";

const renderAction = ({
  title,
  icon,
  href,
  disabled = false,
  keyShortcuts,
  onClick,
}) => m(
  "a.btn.btn-outline-light.me-md-2",
  {
    class: disabled ? "disabled" : "",
    href,
    title,
    disabled,
    "aria-keyshortcuts": keyShortcuts || null,
    // A "disabled" anchor still fires click events (Bootstrap's disabled is
    // CSS-only), so the handler is detached while the action is disabled.
    onclick: disabled ? null : onClick,
  },
  [
    m(`span.fa.${icon}[aria-hidden=true]`),
    " ",
    m("span.d-lg-inline-block.d-none", title),
  ],
);

const renderDownloadAction = (selectedItem, onDownload) => {
  const canDownload = Boolean(selectedItem && selectedItem.download_url);
  const isDirectory = selectedItem?.type === "directory"
    || selectedItem?.type === "symlink";

  return m(
    "a.btn.btn-outline-light.me-md-2",
    {
      class: canDownload ? "" : "disabled",
      href: m.buildPathname(selectedItem?.download_url || "#", {
        disposition: "attachment",
      }),
      title: "Download",
      onclick: (event) => {
        if (!canDownload) {
          event.preventDefault();
          return;
        }
        if (isDirectory && onDownload) {
          event.preventDefault();
          onDownload(selectedItem);
        }
      },
    },
    [
      m("span.fa.fa-download[aria-hidden=true]"),
      " ",
      m("span.d-lg-inline-block.d-none", "Download"),
    ],
  );
};

const renderSelection = (selectedList, selectedItem) => m(
  ".col.py-2.text-nowrap.overflow-hidden",
  m(
    "span",
    (selectedList.length === 1
      && m(
        "span",
        m(
          "i.h5.mb-0.fa.d-none.d-lg-inline",
          {
            class: getFsNodeIconClass(selectedItem),
          },
        ),
        [" ", selectedItem.name],
      ))
    || `Selected ${selectedList.length} items`,
  ),
);

/**
 * Action bar shown while one or more dashboard nodes are selected.
 *
 * The download action is passed to the caller so this view stays free of
 * routing and modal concerns.
 */
export const DashboardFsNodeActionbarView = {
  view(vnode) {
    const {
      selectedList,
      onClose,
      onShare,
      onRename,
      onMove,
      onCopy,
      onRemove,
      onDownload,
      // Server-computed hints for the current folder: `false` disables the
      // actions the backend would reject anyway. `undefined` (no payload)
      // keeps everything enabled.
      canWrite = true,
      shareAllowed = true,
    } = vnode.attrs;
    const selectedItem = selectedList.length === 1 ? selectedList[0] : null;
    // Shared folder links can not be re-shared (no nesting of sharing), and
    // public links can only be created by the owner of the folder.
    const canShare = Boolean(selectedItem)
      && selectedItem.type !== "symlink"
      && shareAllowed;
    // Rename, move and trash are writes; a viewer can not do them anywhere
    // inside a folder they do not own.
    const canMutate = Boolean(selectedItem) && canWrite;

    return m(".row.app-ignore-selection", [
      renderSelection(selectedList, selectedItem),
      m(".col.d-flex.justify-content-end.col-auto", [
        renderDownloadAction(selectedItem, onDownload),
        renderAction({
          title: "Share",
          icon: "fa-share",
          disabled: !canShare,
          onClick: (event) => {
            event.preventDefault();
            if (selectedItem && onShare) {
              onShare(selectedItem);
            }
          },
        }),
        renderAction({
          title: "Rename",
          icon: "fa-edit",
          disabled: !canMutate,
          onClick: (event) => {
            event.preventDefault();
            if (selectedItem && onRename) {
              onRename(selectedItem);
            }
          },
        }),
        renderAction({
          title: "Move",
          icon: "fa-arrow-right-arrow-left",
          disabled: !canMutate,
          onClick: (event) => {
            event.preventDefault();
            if (selectedItem && onMove) {
              onMove(selectedItem);
            }
          },
        }),
        renderAction({
          title: "Copy to my files",
          icon: "fa-copy",
          disabled: !selectedItem,
          onClick: (event) => {
            event.preventDefault();
            if (selectedItem && onCopy) {
              onCopy(selectedItem);
            }
          },
        }),
        renderAction({
          title: "Remove (Del)",
          icon: "fa-trash",
          keyShortcuts: "Delete Shift+Delete",
          disabled: !canWrite,
          onClick: () => {
            if (onRemove) {
              onRemove();
            }
          },
        }),
        m(
          "a.btn.btn-outline-light",
          {
            title: "Close",
            onclick: () => {
              if (onClose) {
                onClose();
              }
            },
          },
          m("span.fa.fa-close[aria-hidden=true]"),
        ),
      ]),
    ]);
  },
};
