import m from "mithril";

import { Modal, closeModal, showModal } from "@polyfile/core/ui-kit/modal";
import { navigateToFsNode } from "../utils/navigateToFsNode";
import Button from "@polyfile/core/ui-kit/button";

const STATUS_LABELS = {
  pending: "Waiting",
  restoring: "Restoring",
  conflict: "Name conflict",
  error: "Failed",
  done: "Restored",
  skipped: "Skipped",
};

const STATUS_CLASSES = {
  pending: "bg-secondary",
  restoring: "bg-primary",
  conflict: "bg-warning text-dark",
  error: "bg-danger",
  done: "bg-success",
  skipped: "bg-secondary",
};


/**
 * A restore monitor in the spirit of the upload monitor: entries are
 * processed one by one, and a name conflict pauses the queue so the user can
 * choose "Keep both" (rename) or "Skip".
 */
const RestoreMonitorModal = {
  oninit(vnode) {
    const entries = vnode.attrs.entries || [];
    vnode.state.jobs = entries.map((entry) => ({
      entry,
      status: "pending",
      error: null,
      result: null,
    }));
    vnode.state.running = false;
    vnode.state.stopped = false;
    vnode.state.navigating = false;
    vnode.state.notices = [];
    vnode.state.implicit = [];
  },

  findConflict(vnode) {
    return vnode.state.jobs.find((job) => job.status === "conflict") || null;
  },

  async processNext(vnode) {
    // Stop only sets a flag; without this check the in-flight loop would
    // keep restoring every remaining entry after an explicit cancel.
    if (vnode.state.stopped) {
      return false;
    }

    const job = this.findConflict(vnode) || vnode.state.jobs.find((item) => item.status === "pending");
    if (!job) {
      vnode.state.running = false;
      return false;
    }
    if (job.status === "conflict") {
      // Waiting for the user to resolve the conflict.
      vnode.state.running = false;
      return false;
    }

    const { service, onDone } = vnode.attrs;
    job.status = "restoring";
    job.error = null;
    try {
      const result = await service.restore(job.entry.id, "fail");
      job.status = "done";
      job.result = result?.node || null;
      if (Array.isArray(result?.notices)) {
        vnode.state.notices.push(...result.notices);
      }
      if (Array.isArray(result?.restored_entries)) {
        vnode.state.implicit.push(...result.restored_entries);
      }
      if (onDone) {
        onDone(result);
      }
    } catch (error) {
      job.status = error?.response?.error_id === "FsNodeExistsError" ? "conflict" : "error";
      job.error = error;
      return job.status !== "conflict";
    }
    return true;
  },

  async run(vnode) {
    if (vnode.state.running || vnode.state.stopped) {
      return;
    }
    vnode.state.running = true;
    // eslint-disable-next-line no-await-in-loop
    while (await this.processNext(vnode)) {
      if (this.findConflict(vnode)) {
        break;
      }
    }
    // eslint-disable-next-line require-atomic-updates
    vnode.state.running = false;
  },

  async resolveConflict(vnode, onConflict) {
    const job = this.findConflict(vnode);
    if (!job || vnode.state.running) {
      return;
    }
    const { service, onDone } = vnode.attrs;
    job.status = "restoring";
    job.error = null;
    try {
      const result = await service.restore(job.entry.id, onConflict);
      job.status = onConflict === "rename" ? "done" : "skipped";
      job.result = onConflict === "rename" ? result?.node || null : null;
      if (Array.isArray(result?.notices)) {
        vnode.state.notices.push(...result.notices);
      }
      if (Array.isArray(result?.restored_entries)) {
        vnode.state.implicit.push(...result.restored_entries);
      }
      if (onDone) {
        onDone(result);
      }
    } catch (error) {
      job.status = "error";
      job.error = error;
    }
    this.run(vnode);
  },

  stop(vnode) {
    vnode.state.stopped = true;
  },

  async navigate(vnode, node) {
    if (vnode.state.navigating || !node?.id) {
      return;
    }
    vnode.state.navigating = true;
    this.stop(vnode);
    const ok = await navigateToFsNode(node);
    if (ok) {
      closeModal(vnode.attrs.modalId);
      return;
    }
    // eslint-disable-next-line require-atomic-updates
    vnode.state.navigating = false;
  },

  isFinished(vnode) {
    return vnode.state.jobs.every((job) => ["done", "error", "skipped"].includes(job.status));
  },

  renderConflict(vnode, job) {
    return m(".alert.alert-warning.py-2", [
      m("div", `"${job.entry.name}" already exists. Keep both or skip this entry?`),
      m(".mt-2.d-flex.gap-2", [
        m(Button, {
          type: "button",
          class: "btn-sm btn-primary",
          onclick: () => this.resolveConflict(vnode, "rename"),
        }, "Keep both"),
        m(Button, {
          type: "button",
          class: "btn-sm btn-outline-secondary",
          onclick: () => this.resolveConflict(vnode, "skip"),
        }, "Skip"),
      ]),
    ]);
  },

  renderJobContent(vnode, job) {
    const node = job.status === "done" ? job.result : null;
    const name = node?.name || job.entry.name;
    const type = node?.type || job.entry.type;

    return [
      m("div.d-flex.justify-content-between.align-items-center", [
        m("span", m("i.fa[aria-hidden=true]", {
          class: type === "directory" ? "fa-folder" : "fa-file",
        }), " ", name),
        m("span.badge", {
          class: STATUS_CLASSES[job.status] || "bg-secondary",
        }, STATUS_LABELS[job.status] || job.status),
      ]),
      job.status === "conflict" && this.renderConflict(vnode, job),
      job.status === "error" && m(".small.text-danger", job.error?.message || "Restore failed"),
    ];
  },

  renderJob(vnode, job) {
    const node = job.status === "done" ? job.result : null;

    if (node?.id) {
      return m("a.list-group-item.list-group-item-action", {
        key: job.entry.id,
        href: "#",
        onclick: (event) => {
          event.preventDefault();
          this.navigate(vnode, node);
        },
      }, this.renderJobContent(vnode, job));
    }

    return m("li.list-group-item", { key: job.entry.id }, this.renderJobContent(vnode, job));
  },

  renderImplicitEntry(vnode, entry, index) {
    const link = m("a", {
      href: "#",
      onclick: (event) => {
        event.preventDefault();
        this.navigate(vnode, entry);
      },
    }, entry.name);

    if (index === 0) {
      return ["Also restored: ", link];
    }
    return [", ", link];
  },

  view(vnode) {
    const { jobs, notices, implicit } = vnode.state;
    const conflict = this.findConflict(vnode);
    const finished = this.isFinished(vnode);

    return m(
      Modal,
      vnode.attrs,
      m(".modal-dialog.modal-dialog-scrollable", m(".modal-content", [
        m(Modal.modalHeader, {
          ...vnode.attrs,
          title: finished ? "Restored from Trash" : "Restore from Trash",
        }),
        m(".modal-body", [
          m("ul.list-group", jobs.map((job) => this.renderJob(vnode, job))),
          implicit.length > 0 && m("p.text-muted.small.mt-3", implicit.map(
            (entry, index) => this.renderImplicitEntry(vnode, entry, index)
          )),
          notices.length > 0 && m("p.text-muted.small", notices.map((notice) => (
            `${notice.type === "merged" ? "Merged into" : "Renamed to"} "${notice.name}"`
          )).join("; ")),
        ]),
        m(".modal-footer", [
          !finished && !conflict && m(Button, {
            type: "button",
            class: "btn-secondary",
            onclick: () => this.stop(vnode),
          }, "Stop"),
          (finished || conflict) && m(Button, {
            type: "button",
            class: "btn-primary",
            onclick: () => closeModal(vnode.attrs.modalId),
          }, "Close"),
        ]),
      ]))
    );
  },

  oncreate(vnode) {
    this.run(vnode);
  },
};

export const showRestoreMonitorModal = (attrs) => showModal(RestoreMonitorModal, attrs);
export { RestoreMonitorModal };
