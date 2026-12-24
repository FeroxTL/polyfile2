import m from "mithril";

import { DashboardShell } from "../components/DashboardShell";
import { TrashList } from "../services/TrashList";
import { showTrashConfirmModal } from "../modals/TrashConfirmModal";
import { showRestoreMonitorModal } from "../modals/RestoreMonitorModal";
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

const renderEmpty = () => m(
  "li.list-group-item.text-center.text-muted.py-4",
  "Trash is empty.",
);

const renderEntry = (service, entry) => m(
  "li.list-group-item.list-group-item-action.py-2.d-flex.align-items-center",
  {
    key: entry.id,
    class: service.selected.has(entry.id) ? "active" : "",
    onclick: (event) => {
      event.preventDefault();
      // Keep the document-level "clear selection" handler from firing.
      event.stopPropagation();
      // Same selection contract as the Files page: plain click replaces,
      // Ctrl/Cmd toggles, Shift selects the block from the anchor.
      service.selectEntry(entry.id, {
        additive: event.ctrlKey || event.metaKey,
        range: event.shiftKey,
      });
    },
  },
  [
    m("span.fsnode-icon.me-2.flex-shrink-0",
      m("i.h5.mb-0.fa[aria-hidden=true]", {
        class: entry.type === "directory" ? "fa-folder" : "fa-file",
      }),
    ),
    m("span.flex-grow-1.text-truncate", { title: entry.name, style: "min-width: 0;" }, entry.name),
    entry.is_shared && m(
      "span.badge.text-bg-info.me-2.flex-shrink-0",
      { title: `Owner: ${entry.owner || "—"}` },
      "Shared",
    ),
    entry.trashed_by && entry.owner !== entry.trashed_by && m(
      "span.small.text-muted.text-nowrap.me-2.d-none.d-md-inline",
      `deleted by ${entry.trashed_by}`,
    ),
    m("span.text-nowrap.ms-2.d-none.d-sm-inline", formatDate(entry.trashed_at)),
  ],
);

const canPurgeSelection = (selected) => selected.every((entry) => entry.can_purge !== false);

const renderSelectionBar = (service, selected) => m("div.d-flex.justify-content-between.align-items-center.w-100", [
  m("span", selected.length === 1
    ? `Selected: ${selected[0].name}`
    : `Selected ${selected.length} items`),
  m(".d-flex.gap-2", [
    m(Button, {
      type: "button",
      class: "btn-sm btn-outline-light",
      onclick: () => {
        showRestoreMonitorModal({
          entries: selected,
          service,
          onDone: () => service.load().catch(() => null),
        });
        service.clearSelected();
      },
    }, [m("span.fa.fa-trash-restore[aria-hidden=true]"), " ", "Restore"]),
    m(Button, {
      type: "button",
      class: "btn-sm btn-outline-light",
      disabled: !canPurgeSelection(selected),
      title: canPurgeSelection(selected)
        ? null
        : "Only the owner of the folder can delete these entries permanently.",
      onclick: () => {
        showTrashConfirmModal({
          entries: selected,
          onConfirm: () => Promise.all(selected.map((entry) => (
            service.deletePermanent(entry.id)
          ))).then(() => service.load()),
        });
      },
    }, [m("span.fa.fa-trash[aria-hidden=true]"), " ", "Delete permanently"]),
    m(Button, {
      type: "button",
      class: "btn-sm btn-outline-light",
      title: "Clear selection",
      onclick: () => service.clearSelected(),
    }, m("span.fa.fa-close[aria-hidden=true]")),
  ]),
]);

const renderEmptyTrashAction = (service) => (
  // Nothing to empty: the action would be a no-op. Entries the user
  // trashed inside foreign trees are purged by their owner, not here.
  service.entries.some((entry) => entry.can_purge !== false) && m(Button, {
    type: "button",
    class: "btn-outline-danger",
    onclick: () => {
      showTrashConfirmModal({
        title: "Empty trash",
        message: "Permanently delete every entry in the Trash?",
        confirmLabel: "Empty trash",
        entries: service.entries,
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
  const selected = service.getSelectedEntries();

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
    vnode.state.onDocumentClick = (event) => {
      // Clicking outside the list or the action bar clears the selection, mirroring the Files page behavior.
      if (!event.target.closest(".app-ignore-selection")) {
        TrashList.clearSelected();
        m.redraw();
      }
    };
    TrashList.load().catch(() => null);
  },

  oncreate(vnode) {
    document.addEventListener("click", vnode.state.onDocumentClick);
  },

  onremove(vnode) {
    document.removeEventListener("click", vnode.state.onDocumentClick);
  },

  view(vnode) {
    const { service } = vnode.state;

    return m(DashboardShell, [
      m(".container-fluid.p-3.p-md-4", [
        renderHeaderSlot(service),
        m("p.text-muted.small", "Items are kept in the Trash for 30 days, then deleted automatically."),
        service.isLoading && m(".text-muted", "Loading..."),
        service.error && m(".alert alert-danger", "Failed to load the Trash."),
        !service.isLoading && !service.error && m(
          "ul.list-group.user-select-none",
          service.entries.length
            ? service.entries.map((entry) => renderEntry(service, entry))
            : [renderEmpty()],
        ),
      ]),
    ]);
  },
};

export { TrashDashboardView };
