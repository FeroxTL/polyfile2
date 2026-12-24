import m from "mithril";

import { getFsNodeIconClass } from "@polyfile/core/utils/fileIcons";

import { DashboardActionMoreMenu } from "./DashboardActionMoreMenu";

// Icon-only action: the `title` tooltip carries the meaning, so the bar stays
// compact and long file names keep their room.
const renderAction = ({
  title,
  icon,
  href,
  disabled = false,
  keyShortcuts,
  onClick,
}) => m(
  "a.btn.btn-outline-light",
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
  m(`span.fa.${icon}[aria-hidden=true]`),
);

const renderDownloadAction = (selectedItem, onDownload) => {
  const canDownload = Boolean(selectedItem && selectedItem.download_url);
  const isDirectory = selectedItem?.type === "directory"
    || selectedItem?.type === "symlink";

  return m(
    "a.btn.btn-outline-light",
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
    m("span.fa.fa-download[aria-hidden=true]"),
  );
};

const renderSelection = (selectedList, selectedItem) => m(
  /* The column must shrink below the name's width: min-width: 0 removes the
     flex item's content-width floor, otherwise it pushes the actions off-screen. */
  ".col.text-truncate",
  { style: "min-width: 0;" },
  m(
    "span",
    { title: selectedItem?.name || null },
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
    // Rename and share need exactly one node; move works on the whole
    // selection (one queue item per node). All are writes: a viewer can not
    // do them anywhere inside a folder they do not own.
    const canShare = Boolean(selectedItem)
      && selectedItem.type !== "symlink"
      && shareAllowed;
    const canRename = Boolean(selectedItem) && canWrite;
    const canMove = selectedList.length > 0 && canWrite;

    // The row is a flex item of the header body: min-width: 0 removes its
    // content-width floor (same fix as the breadcrumb row in fsnode-list.scss),
    // without which a long name overflows the card.
    const renderActions = () => [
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
      // Rename / Move / Copy to live in the "more" menu: keeping them out of
      // the bar leaves room for long file names (7 labelled buttons did not).
      m(DashboardActionMoreMenu, {
        items: [
          {
            icon: "fa-edit",
            title: "Rename",
            disabled: !canRename,
            onClick: () => {
              if (selectedItem && onRename) {
                onRename(selectedItem);
              }
            },
          },
          {
            icon: "fa-arrow-right-arrow-left",
            title: "Move",
            disabled: !canMove,
            onClick: () => {
              if (selectedList.length > 0 && onMove) {
                onMove(selectedList);
              }
            },
          },
          {
            icon: "fa-copy",
            title: "Copy to",
            disabled: selectedList.length === 0,
            onClick: () => {
              if (onCopy) {
                onCopy(selectedList);
              }
            },
          },
        ],
      }),
      renderAction({
        title: "Remove (Del)",
        icon: "fa-trash",
        keyShortcuts: "Delete Shift+Delete",
        disabled: !canWrite,
        // Shift+click pre-checks the permanent-delete box, like Shift+Delete.
        onClick: (event) => {
          if (onRemove) {
            onRemove(Boolean(event?.shiftKey));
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
    ];

    return m(".row.app-ignore-selection.align-items-center.flex-grow-1", {
      style: "min-width: 0;",
    }, [
      renderSelection(selectedList, selectedItem),
      // Two sets from one renderer: spaced buttons from `md` up and, below it,
      // a compact Bootstrap button group. The old per-button `me-md-2` margins
      // collapsed below md and the rounded buttons collided there. The column
      // class feeds the mobile tap-target rules in fsnode-list.scss.
      m(".col.d-flex.justify-content-end.col-auto.fsnode-header__actions", [
        m(".d-none.d-md-flex.gap-2", renderActions()),
        m(".d-md-none.btn-group", renderActions()),
      ]),
    ]);
  },
};
