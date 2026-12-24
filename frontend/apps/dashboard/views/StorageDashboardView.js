import m from "mithril";

import { DashboardShell } from "../components/DashboardShell";
import { DashboardFsNodeActionbarView } from "../components/DashboardFsNodeActionbarView";
import { CopyFsNodeModal } from "../modals/CopyFsNodeModal";
import { MoveFsNodeModal } from "../modals/MoveFsNodeModal";
import { RemoveFsNodeModalComponent } from "../modals/RemoveFsNodeModal";
import { RenameFsNodeModal } from "../modals/RenameFsNodeModal";
import { showTrashConfirmModal } from "../modals/TrashConfirmModal";
import { Quota, formatPercent } from "../services/Quota";
import { StorageUsageList } from "../services/StorageUsageList";
import { FsNodeListView } from "@polyfile/core/components/FsNodeListView";
import { getFsNodeIconClass } from "@polyfile/core/utils/fileIcons";
import { formatBytes } from "@polyfile/core/utils/format";
import Button from "@polyfile/core/ui-kit/button";
import { showModal } from "@polyfile/core/ui-kit/modal";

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

// Bar colors carry meaning: green for live space, gray for trashed, red for
// bytes already committed to permanent deletion.
const STATE_BAR_COLORS = {
  active: "bg-success",
  trash: "bg-secondary",
  pending_purge: "bg-danger",
};

// The type breakdown rotates a fixed palette so its segments stay
// distinguishable; the palette itself carries no meaning.
const TYPE_COLORS = [
  "bg-primary", "bg-info", "bg-success", "bg-warning", "bg-danger", "bg-secondary",
];

const PERCENT_MAX = 100;

const renderQuotaLine = () => {
  const entry = Quota.data?.limits?.find((item) => item.key === "bytes");
  if (!entry || typeof entry.limit !== "number") {
    return m("small.text-muted", "Storage is not limited.");
  }
  const percent = Math.min(PERCENT_MAX, Math.max(0, Number(entry.percent) || 0));

  return m("small.text-muted", `${formatBytes(entry.used)} of ${formatBytes(entry.limit)} used ` +
    `(${formatPercent(percent)})`);
};

/**
 * Selection bar for rows the full action bar must not offer anything on:
 * trashed files reject rename/move/copy/download server-side (they load
 * active nodes only) and pending-purge rows are already queued for the
 * worker. The one action they support is a permanent delete, gated by the
 * server-computed ``can_purge`` (files nested inside a trashed folder are
 * purged together with their entry, not on their own).
 */
const renderInactiveSelectionBar = (service, selected) => {
  const canPurge = selected.every((item) => item.can_purge !== false);

  return m("div.d-flex.justify-content-between.align-items-center.w-100", [
    // Same truncation as the trash selection bar: a long name must clip
    // with an ellipsis instead of wrapping the bar over two lines.
    m("span.flex-grow-1.text-truncate", {
      title: selected.length === 1 ? selected[0].name : null,
      style: "min-width: 0;",
    }, selected.length === 1
      ? `Selected: ${selected[0].name}`
      : `Selected ${selected.length} items`),
    // Same as the trash bar: keep the buttons at their natural width so
    // long names can never squeeze their labels onto a second line.
    m(".d-flex.gap-2.flex-shrink-0", [
      m(Button, {
        type: "button",
        class: "btn-outline-light",
        disabled: !canPurge,
        // Icon-only below `sm`, so the label doubles as the tooltip there.
        title: canPurge
          ? "Delete permanently"
          : "Nested trash entries and files awaiting permanent deletion can not be deleted here.",
        onclick: () => {
          showTrashConfirmModal({
            title: "Delete permanently",
            message: selected.length > 1
              ? `Permanently delete ${selected.length} files?`
              : `Permanently delete "${selected[0].name}"?`,
            entries: selected,
            onConfirm: () => Promise.all(selected.map((item) => (
              service.deletePermanent(item)
            ))).then(() => service.reload()),
          });
        },
      }, [
        m("span.fa.fa-trash[aria-hidden=true]"), " ",
        // The bar has room for labels from `lg` up; below it the buttons are
        // icon-only and the `title` carries the meaning.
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
};

/**
 * Header slot: one persistent card for both states, mirroring ``FsNodeHeaderView``.
 *
 * The shared ``fsnode-header`` class keeps a constant height (``fsnode-list.scss``),
 * so swapping the plain header for the selection action bar does not shift the list.
 */
const renderHeaderSlot = (service) => {
  const selected = service.getSelected();

  if (selected.length > 0) {
    const fullActions = selected.every((item) => item.state === "active");

    return m(".card.fsnode-header.text-bg-dark.sticky-top.app-ignore-selection.mb-3", [
      m(".card-body.fsnode-header__body.p-2.ps-3",
        fullActions
          ? m(DashboardFsNodeActionbarView, {
            selectedList: selected,
            // Everything listed here is the user's own tree; files are
            // not shareable and moves/copy run through the shared queues.
            shareAllowed: false,
            onClose: () => service.clearSelection(),
            onRename: (item) => showModal(RenameFsNodeModal, { fsNode: item }),
            onMove: (items) => showModal(MoveFsNodeModal, { selectedList: items }),
            onCopy: (items) => showModal(CopyFsNodeModal, { selectedList: items }),
            onRemove: (permanent) => showModal(RemoveFsNodeModalComponent, {
              items: selected,
              permanent,
              onDone: () => service.reload().catch(() => null),
            }),
          })
          : renderInactiveSelectionBar(service, selected)),
    ]);
  }

  return m(".card.fsnode-header.app-ignore-selection.mb-3", [
    m(".card-body.fsnode-header__body.p-2.ps-3.justify-content-between", [
      // Text-truncate clips with overflow hidden, and the default heading
      // line-height cuts off descenders (the tail of "g"); lh-base gives room.
      m("h4.mb-0.me-3.text-truncate.lh-base", "Storage management"),
      renderQuotaLine(),
    ]),
  ]);
};

/**
 * Button row between the intro text and the breakdown bars. The listing order is
 * fixed (heaviest first) so that button only states it and stays disabled; the
 * filter button appears while a MIME-group segment is selected and clears it.
 */
const renderListChips = (service) => {
  const activeBucket = service.byType.find((bucket) => bucket.group === service.group);

  const clearFilter = () => {
    service.toggleGroup(null);
    service.load().catch(() => null);
  };

  return m(".btn-group.mb-2", [
    // Listing order is fixed (heaviest first); the button only states it.
    m("button.btn.btn-outline-secondary.disabled", { type: "button", disabled: true }, "Sorted by size ↓"),
    service.group && m("button.btn.btn-outline-secondary", {
      type: "button",
      onclick: clearFilter,
      "aria-label": "Clear group filter",
      title: "Clear group filter",
    }, [
      `Filtered by: ${activeBucket?.label || service.group}`,
      m("span.fa.fa-close.ms-2[aria-hidden=true]"),
    ]),
  ]);
};

/**
 * One stacked breakdown bar plus a compact legend of the non-empty segments.
 *
 * The legend is always visible and covers touch screens (no hover there); the
 * native tooltip on each segment covers desktop. ``onSegmentClick`` turns the
 * segments into real buttons that filter the listing by their group.
 *
 * @param {string} title - Section label rendered above the bar.
 * @param {Object[]} segments - Buckets with ``label``, ``bytes`` and ``files``.
 * @param {number} totalBytes - Listing total; segment widths are relative to it.
 * @param {(segment: Object, index: number) => string} colorFor - Bootstrap bar class per segment.
 * @param {string|null} activeGroup - Group key of the selected segment, or ``null``.
 * @param {((group: string) => void)|null} onSegmentClick - Segment click handler; only set for the type bar.
 * @returns {Object} Mithril vnode.
 */
const renderBreakdown = (title, segments, totalBytes, colorFor, activeGroup = null, onSegmentClick = null) => {
  // Empty buckets (no files at all) have nothing to show, hover or filter.
  const visible = segments.filter((segment) => segment.files > 0);
  // Interactive bars use real buttons so keyboard and screen readers get the
  // affordance for free; decorative ones stay plain divs.
  const barTag = onSegmentClick ? "button.progress-bar" : "div.progress-bar";

  return m(".mb-4", [
    m("h6.text-muted.mb-2", title),
    m(".progress.stacked.overflow-hidden", {
      style: "height: 1.5rem;",
      role: "progressbar",
      "aria-label": title,
    }, visible.map((segment, index) => {
      const percent = totalBytes > 0 ? (segment.bytes / totalBytes) * PERCENT_MAX : 0;
      const interactive = Boolean(onSegmentClick && segment.group);

      return m(barTag, {
        class: `${colorFor(segment, index)}${
          activeGroup !== null && activeGroup !== segment.group ? " opacity-50" : ""
        }`,
        style: `width: ${percent}%;${interactive ? " cursor: pointer;" : ""}`,
        title: `${segment.label}: ${formatBytes(segment.bytes)} (${segment.files} files)`,
        ...(interactive
          ? {
              type: "button",
              onclick: () => onSegmentClick(segment.group),
              "aria-pressed": activeGroup === segment.group ? "true" : "false",
            }
          : {}),
      });
    })),
    visible.length > 0 && m("ul.list-inline.small.text-muted.mb-0.mt-2", [
      ...visible.map((segment) => (
        // Mouse-only shortcut for touch screens; the segments above carry keys.
        m("li.list-inline-item.me-3", {
          ...(onSegmentClick ? { onclick: () => onSegmentClick(segment.group), style: "cursor: pointer;" } : {}),
        }, `${segment.label}: ${formatBytes(segment.bytes)} · ${segment.files} files`)
      )),
    ]),
  ]);
};

export const StorageEmptyListView = {
  view() {
    return m("p.text-center.text-muted.py-4", "No files found.");
  },
};

// Files already waiting for the deletion worker are noise in the file list,
// so only the two non-active states get a badge.
const renderStateBadge = (item) => {
  if (item.state === "pending_purge") {
    return m("span.badge.bg-danger.text-light.me-2.flex-shrink-0", { title: "Awaiting permanent deletion" }, "Pending");
  }
  if (item.state === "trash") {
    return m("span.badge.bg-secondary.me-2.flex-shrink-0", "In Trash");
  }
  return null;
};

/**
 * One storage row: icon, name, the state badge, size and the modified date.
 *
 * Selection follows the Files-page contract (``FsNodeList.selectFsNode``);
 * the row keeps the page's own columns instead of the base node row.
 */
export const StorageFsNodeItemView = {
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
      renderStateBadge(fsNode),
      m("span.small.text-muted.text-nowrap.me-2.d-none.d-md-inline", formatBytes(fsNode.size)),
      m("span.small.text-muted.text-nowrap.ms-2.d-none.d-sm-inline", formatDate(fsNode.modified_at)),
    ]);
  },
};

/**
 * The unified list view with the storage page's own row and empty state, plus
 * the cursor pagination footer; the view mode is fixed (no switcher) and the
 * sort control is hidden.
 */
export class StorageDashboardListView extends FsNodeListView {
  FsNodeChildView = StorageFsNodeItemView
  EmptyListView = StorageEmptyListView
}

const StorageDashboardView = {
  oninit(vnode) {
    vnode.state.service = StorageUsageList;
    // The quota line needs a payload; the shared service honors its cache TTL.
    Quota.load().catch(() => null);
    StorageUsageList.load().catch(() => null);
  },

  view(vnode) {
    const { service } = vnode.state;

    return m(DashboardShell, [
      m(".container-fluid.p-3.p-md-4", [
        renderHeaderSlot(service),
        m("p.text-muted.small", [
          "All your files that still take up space — including those ",
          "in the Trash and awaiting permanent deletion.",
        ]),
        renderListChips(service),

        renderBreakdown(
          "By type",
          service.byType,
          service.totals.bytes,
          (segment, index) => TYPE_COLORS[index % TYPE_COLORS.length],
          // Clicking a segment filters the listing by it; clicking it again clears.
          service.group,
          (group) => {
            service.toggleGroup(group);
            service.load().catch(() => null);
          },
        ),
        renderBreakdown(
          "By state",
          service.byState,
          service.totals.bytes,
          (segment) => STATE_BAR_COLORS[segment.state] || "bg-secondary",
        ),

        m(StorageDashboardListView, {
          fsnodeList: service,
          navigationHandler: null,
          showSortControl: false,
          onRetry: () => service.load(),
        }),
      ]),
    ]);
  },
};

export { StorageDashboardView };
