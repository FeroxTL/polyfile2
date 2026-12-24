import m from "mithril";

import { DashboardShell } from "../components/DashboardShell";
import { TrashList } from "../services/TrashList";
import { showTrashConfirmModal } from "../modals/TrashConfirmModal";
import { showRestoreMonitorModal } from "../modals/RestoreMonitorModal";
import { FsNodeListView } from "@polyfile/core/components/FsNodeListView";
import { getFsNodeIconClass } from "@polyfile/core/utils/fileIcons";
import Button from "@polyfile/core/ui-kit/button";

const formatDate = (value) => {
  if (!value) {
    return "—";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }
  return date.toLocaleString();
};

/**
 * One trash row: icon, name, the shared badge, who deleted it and when.
 *
 * Selection follows the Files-page contract (``FsNodeList.selectFsNode``);
 * the row keeps the page's own columns instead of the base node row.
 */
export const TrashFsNodeItemView = {
  view(vnode) {
    const { fsnodeList, fsNode } = vnode.attrs;

    return m("li.list-group-item.list-group-item-action.py-2.d-flex.align-items-center", {
      role: "option",
      class: fsNode.selected ? "active" : "",
      "aria-selected": fsNode.selected ? "true" : "false",
      onclick: (event) => {
        event.preventDefault();
        // Keep the document-level "clear selection" handler from firing.
        event.stopPropagation();
        fsnodeList.selectFsNode(fsNode, {
          additive: event.ctrlKey || event.metaKey,
          range: event.shiftKey,
        });
      },
    }, [
      m("span.fsnode-icon.me-2.flex-shrink-0",
        m("i.h5.mb-0.fa[aria-hidden=true]", { class: getFsNodeIconClass(fsNode) }),
      ),
      m("span.flex-grow-1.text-truncate", { title: fsNode.name, style: "min-width: 0;" }, fsNode.name),
      fsNode.is_shared && m(
        "span.badge.text-bg-info.me-2.flex-shrink-0",
        { title: `Owner: ${fsNode.owner || "—"}` },
        "Shared",
      ),
      fsNode.trashed_by && fsNode.owner !== fsNode.trashed_by && m(
        "span.small.text-muted.text-nowrap.me-2.d-none.d-md-inline",
        `deleted by ${fsNode.trashed_by}`,
      ),
      m("span.text-nowrap.ms-2.d-none.d-sm-inline", formatDate(fsNode.trashed_at)),
    ]);
  },
};

export const TrashEmptyListView = {
  view() {
    return m("p.text-center.text-muted.py-4", "Trash is empty.");
  },
};

/**
 * The unified list view with the trash's own row and empty state; the view
 * mode is fixed (no switcher) and the sort control is hidden.
 */
export class TrashDashboardListView extends FsNodeListView {
  FsNodeChildView = TrashFsNodeItemView
  EmptyListView = TrashEmptyListView
}

const canPurgeSelection = (selected) => selected.every((entry) => entry.can_purge !== false);

const renderSelectionBar = (service, selected) => m("div.d-flex.justify-content-between.align-items-center.w-100", [
  // The name column must shrink below its content width and clip with an
  // ellipsis, otherwise a long entry name wraps the bar over two lines.
  m("span.flex-grow-1.text-truncate", {
    title: selected.length === 1 ? selected[0].name : null,
    style: "min-width: 0;",
  }, selected.length === 1
    ? `Selected: ${selected[0].name}`
    : `Selected ${selected.length} items`),
  // The button group must not shrink: squeezed buttons wrap their labels
  // and grow taller when the selected name is long.
  m(".d-flex.gap-2.flex-shrink-0", [
    m(Button, {
      type: "button",
      class: "btn-outline-light",
      title: "Restore",
      onclick: () => {
        showRestoreMonitorModal({
          entries: selected,
          service,
          onDone: () => service.load().catch(() => null),
        });
        service.clearSelection();
      },
    }, [
      m("span.fa.fa-trash-restore[aria-hidden=true]"), " ",
      // The bar has room for labels from `lg` up; below it the buttons are
      // icon-only and the `title` carries the meaning.
      m("span.d-none.d-lg-inline", "Restore"),
    ]),
    m(Button, {
      type: "button",
      class: "btn-outline-light",
      disabled: !canPurgeSelection(selected),
      title: canPurgeSelection(selected)
        ? "Delete permanently"
        : "Only the owner of the folder can delete these entries permanently.",
      onclick: () => {
        showTrashConfirmModal({
          entries: selected,
          onConfirm: () => Promise.all(selected.map((entry) => (
            service.deletePermanent(entry.id)
          ))).then(() => service.load()),
        });
      },
    }, [
      m("span.fa.fa-trash[aria-hidden=true]"), " ",
      m("span.d-none.d-lg-inline", "Delete permanently"),
    ]),
    m(Button, {
      type: "button",
      class: "btn-outline-light",
      title: "Clear selection",
      onclick: () => service.clearSelection(),
    }, m("span.fa.fa-close[aria-hidden=true]")),
  ]),
]);

const renderEmptyTrashAction = (service) => (
  // Nothing to empty: the action would be a no-op. Entries the user
  // trashed inside foreign trees are purged by their owner, not here.
  service.elements.some((entry) => entry.can_purge !== false) && m(Button, {
    type: "button",
    class: "btn-outline-danger",
    onclick: () => {
      showTrashConfirmModal({
        title: "Empty trash",
        message: "Permanently delete every entry in the Trash?",
        confirmLabel: "Empty trash",
        entries: service.elements,
        onConfirm: () => service.empty().then(() => service.load()),
      });
    },
  }, [m("span.fa.fa-trash[aria-hidden=true]"), " ", "Empty trash"])
);

/**
 * Header slot: one persistent card for both states, mirroring
 * ``StorageDashboardView`` (and ``FsNodeHeaderView`` on the Files page).
 *
 * The shared ``fsnode-header`` class keeps a constant height, so swapping the
 * plain header for the selection action bar does not shift the list.
 */
const renderHeaderSlot = (service) => {
  const selected = service.getSelected();

  if (selected.length > 0) {
    return m(".card.fsnode-header.text-bg-dark.sticky-top.app-ignore-selection.mb-3", [
      m(".card-body.fsnode-header__body.p-2.ps-3", renderSelectionBar(service, selected)),
    ]);
  }

  return m(".card.fsnode-header.app-ignore-selection.mb-3", [
    m(".card-body.fsnode-header__body.p-2.ps-3.justify-content-between", [
      // Text-truncate clips with overflow hidden, and the default heading
      // line-height cuts off descenders of the page title; lh-base gives room.
      m("h4.mb-0.me-3.text-truncate.lh-base", "Trash"),
      renderEmptyTrashAction(service),
    ]),
  ]);
};

const TrashDashboardView = {
  oninit(vnode) {
    vnode.state.service = TrashList;
    TrashList.load().catch(() => null);
  },

  view(vnode) {
    const { service } = vnode.state;

    return m(DashboardShell, [
      m(".container-fluid.p-3.p-md-4", [
        renderHeaderSlot(service),
        m("p.text-muted.small", "Items are kept in the Trash for 30 days, then deleted automatically."),
        m(TrashDashboardListView, {
          fsnodeList: service,
          navigationHandler: null,
          showSortControl: false,
          onRetry: () => service.load(),
        }),
      ]),
    ]);
  },
};

export { TrashDashboardView };
