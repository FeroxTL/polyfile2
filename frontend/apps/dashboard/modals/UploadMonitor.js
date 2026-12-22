import m from "mithril";

import { Modal, closeModal, showModal } from "@polyfile/core/ui-kit/modal";
import { RenameFsNodeModal } from "./RenameFsNodeModal";
import { UploadManager } from "../services/UploadManager";
import { formatBytes } from "@polyfile/core/utils/format";

const STATUS_CLASSES = {
  failed: "bg-danger",
  working: "bg-success",
  done: "bg-success",
  stopped: "bg-secondary",
  idle: "bg-secondary",
};
const PERCENT_MAX = 100;

const getManager = (vnode) => vnode.attrs.manager || UploadManager;

const stopPropagation = (event) => {
  event.stopPropagation();
};

// The actions menu is rendered with fixed positioning.
// Neither the panel nor the modal can clip it.
// The estimate only decides whether the menu opens up or down.
const MENU_GAP = 6;
const MENU_HEIGHT = 56;
const MENU_MARGIN = 8;

const actionsMenuStyle = (rect) => {
  if (!rect || typeof window === "undefined") {
    return "";
  }

  const openUp = rect.bottom + MENU_GAP + MENU_HEIGHT > window.innerHeight - MENU_MARGIN;
  const top = openUp
    ? rect.top - MENU_GAP - MENU_HEIGHT
    : rect.bottom + MENU_GAP;
  const right = Math.max(MENU_MARGIN, window.innerWidth - rect.right);

  return `top: ${Math.max(MENU_MARGIN, top)}px; right: ${right}px;`;
};

const toggleActionsMenu = (vnode, event) => {
  stopPropagation(event);
  vnode.state.menuOpen = !vnode.state.menuOpen;
  if (vnode.state.menuOpen) {
    vnode.state.menuStyle = actionsMenuStyle(
      event.currentTarget.getBoundingClientRect(),
    );
  }
};

const closeActionsMenu = (vnode, event) => {
  if (event) {
    stopPropagation(event);
  }
  vnode.state.menuOpen = false;
};

const jobPercent = (job) => {
  if (job.status === "done") {
    return PERCENT_MAX;
  }
  if (!job.size) {
    return 0;
  }
  return Math.min(
    PERCENT_MAX,
    Math.round(((job.loaded || 0) / job.size) * PERCENT_MAX),
  );
};

const isFailedJob = (job) => job.status === "error" || job.status === "conflict";

/** @param {(string, Object) => string} msg - Queue catalog resolver. */
const jobErrorText = (job, msg) => {
  if (job.status === "conflict") {
    return job.error?.existingType === "directory"
      ? "directory already exists"
      : "file already exists";
  }
  if (job.error?.code === 0) {
    return "network error";
  }
  return job.error?.detail || msg("failed");
};

const jobStatusText = (job, msg) => {
  if (isFailedJob(job)) {
    return jobErrorText(job, msg);
  }
  if (job.status === "canceled") {
    return "Canceled";
  }
  return `${jobPercent(job)}%`;
};

const TRASH_URL = "/trash";
const QUOTA_ERROR_IDS = new Set([
  "QuotaExceeded",
  "FileTooLarge",
  "TooManyConcurrentUploads",
]);

const errorMessage = (job, msg) => {
  if (job.status === "conflict") {
    return job.error?.existingType === "directory"
      ? msg("error_conflict_directory", { name: job.name })
      : msg("error_conflict_file", { name: job.name });
  }
  if (job.error?.code === 0) {
    return msg("error_network", { name: job.name });
  }
  const { error } = job;
  if (error?.errorId === "FileTooLarge" && error.limit !== null) {
    return msg("error_too_large", { name: job.name, size: job.size, limit: error.limit });
  }
  if (error?.errorId === "QuotaExceeded"
    && error.limit !== null && error.used !== null) {
    return msg("error_quota_exceeded", {
      detail: error.detail,
      used: error.used,
      limit: error.limit,
      remaining: error.remaining,
      dimension: error.dimension,
    });
  }
  return error?.detail || msg("error_default", { name: job.name });
};

/** Quota rejections point the user at storage management. */
const isQuotaError = (job) => Boolean(
  job.error?.errorId && QUOTA_ERROR_IDS.has(job.error.errorId),
);

const collapseIcon = (collapsed) => (collapsed ? "fa-chevron-up" : "fa-chevron-down");

const actionButton = (label, className, onClick) => m(
  `button.btn.btn-sm.${className}`,
  {
    type: "button",
    onclick: (event) => {
      stopPropagation(event);
      onClick();
    },
  },
  label,
);

const UploadMonitorHeader = {
  oninit(vnode) {
    vnode.state.menuOpen = false;
    vnode.state.menuStyle = "";
  },

  view(vnode) {
    const manager = getManager(vnode);
    const modal = vnode.attrs.mode === "modal";
    const msg = (key, params) => manager.getMessage(key, params);
    const { status } = manager;
    const showPercent = status !== "idle";

    if (!manager.hasPendingWork) {
      vnode.state.menuOpen = false;
    }

    return m(
      ".upload-monitor__header.modal-header.border-0",
      {
        class: `${STATUS_CLASSES[status] || "bg-secondary"} text-white`
          + `${modal ? " upload-monitor__header--modal" : ""}`,
        onclick: modal ? null : () => manager.toggle(),
      },
      [
        m(".upload-monitor__progress", { style: `width: ${manager.percent}%` }),
        m(".d-flex.align-items-center.gap-2.w-100.position-relative", [
          m(".flex-grow-1.min-width-0", [
            m(".fw-semibold.text-truncate", msg(status)),
            showPercent && m(
              ".small.text-white-50",
              manager.progressText
                || `${manager.percent}% · ${manager.completedCount}/${manager.totalCount} ${msg("progress_unit")}`,
            ),
          ]),
          manager.hasPendingWork && m(
            "button.upload-monitor__actions-toggle.btn.btn-sm.btn-link.text-white.p-1",
            {
              type: "button",
              "aria-label": msg("menu_actions"),
              "aria-haspopup": "menu",
              "aria-expanded": vnode.state.menuOpen ? "true" : "false",
              onclick: (event) => toggleActionsMenu(vnode, event),
            },
            m("span.fa.fa-ellipsis-vertical[aria-hidden=true]"),
          ),
          !modal && m(
            "button.upload-monitor__collapse.btn.btn-sm.btn-link.text-white.p-1",
            {
              type: "button",
              title: manager.collapsed ? "Expand" : "Collapse",
              "aria-label": manager.collapsed ? "Expand" : "Collapse",
              "aria-expanded": manager.collapsed ? "false" : "true",
              onclick: (event) => {
                stopPropagation(event);
                manager.toggle();
              },
            },
            m(
              `span.fa.${collapseIcon(manager.collapsed)}[aria-hidden=true]`,
            ),
          ),
          (modal || manager.isFinished) && m(
            "button.upload-monitor__close.btn.btn-sm.btn-link.text-white.p-1",
            {
              type: "button",
              title: "Close",
              "aria-label": "Close",
              onclick: (event) => {
                stopPropagation(event);
                if (modal) {
                  // Dismiss hides the queue without dropping its list, so reopening
                  // it from the navbar still shows what happened; a new batch makes
                  // it visible again. See uploadQueueStateClass() in the mobile navbar.
                  manager.visible = false;
                  closeModal(vnode.attrs.modalId);
                  return;
                }
                manager.close();
              },
            },
            m("span.fa.fa-xmark[aria-hidden=true]"),
          ),
        ]),
        manager.hasPendingWork && vnode.state.menuOpen && [
          m(".upload-monitor__menu-backdrop", {
            onclick: (event) => closeActionsMenu(vnode, event),
          }),
          m("ul.upload-monitor__menu.dropdown-menu.show", {
            style: vnode.state.menuStyle,
            onclick: stopPropagation,
          }, [
            m("li", m(
              "button.dropdown-item",
              {
                type: "button",
                onclick: (event) => {
                  closeActionsMenu(vnode, event);
                  manager.cancelAll();
                },
              },
              msg("cancel_all"),
            )),
          ]),
        ],
      ],
    );
  },
};

/**
 * Open the shared name prompt for a conflicting upload: confirming hands the
 * new name back to the queue manager instead of the rename API.
 */
const openUploadAsModal = (job, msg) => {
  showModal(RenameFsNodeModal, {
    title: msg("upload_as_item"),
    confirmLabel: msg("upload_item"),
    // The server names the next free variant; without it the prompt starts from
    // the uploaded file's own name so the user types one explicitly.
    name: job.error?.suggestedName ?? job.name,
    onConfirm: (newName) => UploadManager.renameTo(job, newName),
  });
};

const renderFirstError = (manager) => {
  const job = manager.firstError;
  if (!job) {
    return null;
  }

  const msg = (key, params) => manager.getMessage(key, params);
  const directoryConflict = job.status === "conflict"
    && job.error?.existingType === "directory";
  const canRetry = job.status === "error" && job.error?.retryable;
  const message = errorMessage(job, msg);

  return m(".alert.alert-danger.mb-3.py-2", [
    m("div", message),
    isQuotaError(job) && m(
      `a.small[href=${TRASH_URL}]`,
      msg("quota_link"),
    ),
    m(".d-flex.gap-2.mt-2", [
      job.status === "conflict" && !directoryConflict
        && actionButton(msg("replace_item"), "btn-danger", () => manager.replace(job)),
      job.status === "conflict" && !directoryConflict
        && actionButton(
          msg("upload_as_item"),
          // Filled white keeps it readable on the red alert; an outline button
          // looked like plain light text and offered no affordance.
          "bg-white border-0 text-danger",
          () => openUploadAsModal(job, msg),
        ),
      canRetry && actionButton(msg("retry_item"), "btn-danger", () => manager.retry(job)),
      actionButton(msg("skip_item"), "btn-outline-danger", () => manager.skip(job)),
    ]),
  ]);
};

const renderJob = (job, msg) => m(
  ".upload-monitor__job.d-flex.align-items-start.gap-2.border-bottom",
  { key: job.id },
  [
    m(".flex-grow-1.min-width-0", [
      m(".text-truncate", { title: job.name }, job.name),
      job.size !== null && m(".small.text-secondary", formatBytes(job.size)),
    ]),
    m(
      ".small.flex-shrink-0.text-end.upload-monitor__job-status",
      { class: isFailedJob(job) ? "text-danger" : "text-secondary" },
      jobStatusText(job, msg),
    ),
  ],
);

const UploadMonitorBody = {
  view(vnode) {
    const manager = getManager(vnode);
    const modal = vnode.attrs.mode === "modal";
    const msg = (key, params) => manager.getMessage(key, params);

    return m(
      ".upload-monitor__body",
      { class: modal ? "modal-body" : "" },
      [
        renderFirstError(manager),
        manager.jobs.length === 0
          ? m(".text-secondary.py-3", msg("idle"))
          : m(".upload-monitor__list", manager.jobs.map((job) => renderJob(job, msg))),
      ],
    );
  },
};

/**
 * Whether the docked monitor panel is actually on screen.
 *
 * The panel is hidden below the `md` breakpoint (`d-none d-md-flex`), so on a
 * phone or a narrow window a queue has to be shown in the monitor modal
 * instead.
 *
 * @returns {boolean} True when the docked panel is visible.
 */
export const isDockedMonitorVisible = () => (
  typeof window === "undefined"
  || typeof window.matchMedia !== "function"
  || window.matchMedia("(min-width: 768px)").matches
);

/**
 * Panel docked to the bottom-right corner on desktop, without a backdrop.
 */
export const UploadMonitorDocked = {
  view(vnode) {
    const manager = getManager(vnode);
    if (!manager.visible) {
      return null;
    }

    return m(".upload-monitor.d-none.d-md-flex.flex-column", [
      m(UploadMonitorHeader, { manager, mode: "docked" }),
      !manager.collapsed && m(UploadMonitorBody, { manager, mode: "docked" }),
    ]);
  },
};

/**
 * Standard modal used by the mobile navbar button.
 */
export const UploadMonitorModal = {
  backdrop: true,

  view(vnode) {
    const manager = getManager(vnode);

    return m(
      Modal,
      vnode.attrs,
      m(
        ".modal-dialog.modal-dialog-scrollable",
        m(".modal-content", [
          m(UploadMonitorHeader, {
            manager,
            mode: "modal",
            modalId: vnode.attrs.modalId,
          }),
          m(UploadMonitorBody, { manager, mode: "modal" }),
        ]),
      ),
    );
  },
};
