import m from "mithril";

import { formatBytes } from "@polyfile/core/utils/format";
import { Modal, showModal } from "@polyfile/core/ui-kit/modal";
import {
  Quota,
  DANGER_PERCENT,
  WARNING_PERCENT,
  formatPercent,
  percentClass,
  primaryLimit,
} from "../services/Quota";

const PERCENT_MAX = 100;
const TRASH_URL = "/trash";

/** Value formatter for a limit dimension (bytes vs plain counts). */
const formatValue = (entry, value) => (
  entry?.unit === "bytes" ? formatBytes(value) : String(value ?? 0)
);

/** Whether a limit entry tracks cumulative usage (``max_file_size`` does not). */
const hasUsage = (entry) => typeof entry?.used === "number";

/**
 * Right-hand side of a dimension row: ``used / limit``, the limit alone for a
 * per-file limit, or «Unlimited» when there is no cap.
 *
 * @param {Object} entry - Limit entry from the quota payload.
 * @returns {string} Human-readable usage.
 */
export const describeUsage = (entry) => {
  if (entry?.limit === null || typeof entry?.limit !== "number") {
    return "Unlimited";
  }
  if (!hasUsage(entry)) {
    return formatValue(entry, entry.limit);
  }
  return `${formatValue(entry, entry.used)} / ${formatValue(entry, entry.limit)}`;
};

/**
 * Remaining-allowance text for a cumulative dimension row.
 *
 * @param {Object} entry - Limit entry from the quota payload.
 * @returns {string} e.g. "1.5 GB left" or "Unlimited".
 */
export const describeRemaining = (entry) => {
  if (!hasUsage(entry) || typeof entry?.remaining !== "number") {
    return "Unlimited";
  }
  return `${formatValue(entry, entry.remaining)} left`;
};

const progressBar = (entry) => {
  const percent = Math.min(PERCENT_MAX, Math.max(0, Number(entry.percent) || 0));
  return m(
    ".progress",
    { style: "height: 6px;" },
    m(".progress-bar", {
      class: percentClass(entry.percent),
      role: "progressbar",
      style: `width: ${percent}%`,
      "aria-valuenow": Math.round(percent),
      "aria-valuemin": 0,
      "aria-valuemax": PERCENT_MAX,
      "aria-label": `${entry.label}: ${formatPercent(entry.percent)}`,
    }),
  );
};

const renderLimitRow = (entry) => m(
  ".mb-3",
  { key: entry.key },
  [
    m(".d-flex.justify-content-between.small", [
      m("span.fw-semibold", entry.label),
      m("span.text-secondary", describeUsage(entry)),
    ]),
    // A per-file limit is not cumulative: no bar, no percentage.
    hasUsage(entry) && progressBar(entry),
    m(".d-flex.justify-content-between.small.text-secondary", [
      m("span", hasUsage(entry) ? describeRemaining(entry) : ""),
      typeof entry.percent === "number" ? m("span", formatPercent(entry.percent)) : null,
    ]),
  ],
);

const renderLimits = (payload) => {
  if (!payload?.limits?.length) {
    return m("p.text-secondary.mb-0", "No limits are configured for your account.");
  }
  return m("div", payload.limits.map(renderLimitRow));
};

/** Extra row while tombstoned bytes still await physical deletion. */
const pendingRow = (payload) => {
  const bytes = Number(payload?.pending_bytes ?? 0);
  if (bytes <= 0) {
    return null;
  }
  return m("p.small.text-secondary", `${formatBytes(bytes)} waiting for permanent deletion`);
};

const renderModalBody = (payload) => {
  if (payload === null) {
    return Quota.error
      ? m(".text-center.py-3", [
        m("p.text-danger", "Could not load your quota."),
        m("button.btn.btn-outline-primary.btn-sm", {
          type: "button",
          onclick: () => Quota.refresh(),
        }, "Retry"),
      ])
      : m(".text-center.text-secondary.py-3", [
        m(".spinner-border.spinner-border-sm.me-2[role=status]"),
        "Loading quota…",
      ]);
  }

  return m("div", [
    payload.source && m("p.small.text-secondary", `Policy: ${payload.source}`),
    renderLimits(payload),
    pendingRow(payload),
    Quota.error && m(
      ".alert.alert-warning.py-2.mb-0",
      "Could not refresh your quota; showing the last known values.",
    ),
    Quota.loading && m(".small.text-secondary", "Refreshing…"),
  ]);
};

/**
 * Quota details modal, opened from the compact sidebar widget.
 *
 * Data are loaded when the modal opens; the service cache keeps repeated
 * opens cheap. Esc, the close button and a backdrop click all close it via
 * the shared :data:`Modal` component.
 */
export const QuotaModal = {
  oninit() {
    Quota.load();
  },

  view(vnode) {
    return m(
      Modal,
      vnode.attrs,
      m(
        ".modal-dialog.modal-dialog-centered",
        m(".modal-content", [
          m(Modal.modalHeader, { title: "Storage quota", ...vnode.attrs }),
          m(".modal-body", renderModalBody(Quota.data)),
          m(".modal-footer.justify-content-between", [
            m(".d-flex.gap-2.align-items-center", [
              m("button.btn.btn-outline-secondary.btn-sm", {
                type: "button",
                disabled: Quota.loading,
                onclick: () => Quota.refresh(),
              }, [
                Quota.loading && m("span.spinner-border.spinner-border-sm.me-1[aria-hidden=true]"),
                "Refresh",
              ]),
              m(`a.small[href=${TRASH_URL}]`, "Free up space"),
            ]),
            Quota.loading && m(".small.text-secondary", "Refreshing…"),
          ]),
        ]),
      ),
    );
  },
};

/**
 * Compact quota progress bar for the sidebar profile section.
 *
 * Shows the primary dimension (bytes when limited, otherwise the busiest
 * limited dimension). Clicking it opens :data:`QuotaModal`.
 */
export const QuotaWidget = {
  oninit() {
    Quota.load();
  },

  view() {
    if (Quota.data === null) {
      return Quota.error
        ? m("button.btn.btn-link.btn-sm.p-0.small", {
          type: "button",
          onclick: () => Quota.refresh(),
        }, "Quota unavailable — retry")
        : m(".small.text-secondary", "Loading quota…");
    }

    if (!Quota.data.enabled) {
      return null;
    }

    const primary = primaryLimit(Quota.data.limits);
    if (primary === null) {
      return m("button.btn.btn-link.btn-sm.p-0.small", {
        type: "button",
        "aria-label": "No limits. Show quota details",
        onclick: () => showModal(QuotaModal),
      }, "No limits");
    }

    const percent = Number(primary.percent) || 0;
    const overLimit = percent >= PERCENT_MAX;

    return m(
      "button.btn.btn-sm.w-100.p-1.text-start.border-0.bg-transparent",
      {
        type: "button",
        "aria-label": `${primary.label}: ${formatPercent(primary.percent)} used. Show quota details`,
        onclick: () => showModal(QuotaModal),
      },
      [
        m(".d-flex.justify-content-between.small", [
          m("span.fw-semibold", primary.label),
          m("span.text-secondary", describeUsage(primary)),
        ]),
        progressBar(primary),
        overLimit && m(
          ".small.text-danger.mt-1",
          "Over quota: uploads and new items are blocked until you free space.",
        ),
      ],
    );
  },
};

/**
 * Minimal quota chip for the mobile top bar: database icon + the primary
 * percentage, colored by the same thresholds as the sidebar bar. Tapping
 * opens :data:`QuotaModal`. Renders nothing while quotas are disabled.
 */
export const QuotaIndicator = {
  oninit() {
    Quota.load();
  },

  view() {
    if (Quota.data === null) {
      // Placeholder keeps the bar layout stable while the first load lands.
      return m("button.btn.btn-outline-secondary.me-2[type=button][disabled]", {
        "aria-label": "Quota loading",
      }, m("span.fa.fa-database[aria-hidden=true]"));
    }

    if (!Quota.data.enabled) {
      return null;
    }

    const primary = primaryLimit(Quota.data.limits);
    if (primary === null) {
      return m("button.btn.btn-outline-secondary.me-2[type=button]", {
        "aria-label": "No limits. Show quota details",
        onclick: () => showModal(QuotaModal),
      }, [
        m("span.fa.fa-database[aria-hidden=true]"),
        m("span.d-none.d-sm-inline.ms-1", "∞"),
      ]);
    }

    const percent = Number(primary.percent) || 0;
    const overLimit = percent >= PERCENT_MAX;
    let buttonClass = "btn-outline-secondary";
    if (overLimit) {
      buttonClass = "btn-danger";
    } else if (percent > DANGER_PERCENT) {
      buttonClass = "btn-outline-danger";
    } else if (percent >= WARNING_PERCENT) {
      buttonClass = "btn-outline-warning";
    }

    return m(
      `button.btn.me-2.${buttonClass}[type=button]`,
      {
        "aria-label": `${primary.label}: ${formatPercent(primary.percent)} used. Show quota details`,
        onclick: () => showModal(QuotaModal),
      },
      [
        m("span.fa.fa-database[aria-hidden=true]"),
        // Rounded percentage keeps the chip narrow; aria-label stays precise.
        // Hidden on xs to keep the mobile top-bar compact.
        m("span.d-none.d-sm-inline.ms-1", `${Math.round(percent)}%`),
        overLimit && m("span.fa.fa-exclamation-triangle.ms-1[aria-hidden=true]"),
      ],
    );
  },
};
