import m from "mithril";

import { FsNodeList } from "@polyfile/core/services/FsNodeList";
import Button from "@polyfile/core/ui-kit/button";
import { Modal, closeModal, showModal } from "@polyfile/core/ui-kit/modal";
import { DashboardFsNode } from "../models/DashboardFsNode";
import { DashboardFsNodeList } from "../services/DashboardFsNodeList";
import { CopyManager } from "../services/CopyManager";
import { getApiErrorDetail } from "./Errors";
import { UploadMonitorModal, isDockedMonitorVisible } from "./UploadMonitor";
import {
  getTargetId,
  loadDirectory,
  renderBreadcrumbs,
  canWriteDirectory,
  renderDirectories,
  renderLoadMore,
} from "./destinationPicker";

/**
 * "Copy to" dialog: picks one destination for the selection and hands it to
 * the copy queue. Progress and per-item errors live in the shared upload
 * monitor (the docked panel on desktop, the queue modal on mobile), not in
 * this picker.
 */

const getSelectedNodes = (vnode) => {
  const passed = vnode.attrs.selectedList;
  if (passed && passed.length > 0) {
    return passed;
  }
  return DashboardFsNodeList.getSelected();
};

/**
 * Whether the destination picker state allows submitting.
 *
 * Copying into the source's own parent is allowed (a duplicate), and the
 * descendant checks stay on the backend.
 *
 * @param {Object} vnode - Modal vnode.
 * @returns {boolean} True when "Copy here" can be submitted.
 */
export const canCopyHere = (vnode) => (
  !vnode.state.loading
  && vnode.state.fsNodeList.current !== null
  && vnode.state.selectedNodes.length > 0
);

/**
 * Queue the selection and close the picker.
 *
 * Progress lives in the same monitor as uploads: the docked panel on desktop,
 * the monitor modal on mobile. Both are driven by `CopyManager`, so nothing
 * is duplicated per copy.
 *
 * @param {Object} vnode - Modal vnode.
 * @returns {void}
 */
export const enqueueCopy = (vnode) => {
  if (!canCopyHere(vnode)) {
    return;
  }
  CopyManager.enqueue(vnode.state.selectedNodes, getTargetId(vnode));
  closeModal(vnode.attrs.modalId);
  if (!isDockedMonitorVisible()) {
    showModal(UploadMonitorModal, { manager: CopyManager });
  }
};

const CopyFsNodeModal = {
  oninit(vnode) {
    vnode.state.selectedNodes = getSelectedNodes(vnode);
    vnode.state.fsNodeList = new FsNodeList(DashboardFsNode);
    vnode.state.loading = false;
    vnode.state.error = null;

    loadDirectory(vnode, null);
  },

  onremove(vnode) {
    if (vnode.state.loadMoreObserver) {
      vnode.state.loadMoreObserver.disconnect();
      vnode.state.loadMoreObserver = null;
    }
  },

  view(vnode) {
    const { selectedNodes } = vnode.state;
    const count = selectedNodes.length;
    const title = count === 1 ? `Copy "${selectedNodes[0].name}"` : `Copy ${count} items`;
    const canSubmit = canCopyHere(vnode);

    return m(
      Modal,
      vnode.attrs,
      m(".modal-dialog",
        m(".modal-content", [
          m(Modal.modalHeader, { title, ...vnode.attrs }),
          m("form.has-validation", {
            onsubmit: (event) => {
              event.preventDefault();
              if (canSubmit) {
                enqueueCopy(vnode);
              }
            },
          }, [
            m(".modal-body", [
              vnode.state.error && m(
                ".alert.alert-danger",
                getApiErrorDetail(vnode.state.error),
              ),
              m("p", [
                "Choose a destination for ",
                count === 1 ? m("strong", selectedNodes[0].name) : `${count} item(s)`,
                ". The originals stay where they are.",
              ]),
              renderBreadcrumbs(vnode),
              vnode.state.loading
                ? m(".text-muted", "Loading…")
                : [renderDirectories(vnode, {
                  isRowDisabled: (directory) => {
                    if (selectedNodes.some((node) => node.id === directory.id)) {
                      return "Cannot copy a directory into itself";
                    }
                    if (!canWriteDirectory(directory)) {
                      return "This folder is read-only";
                    }
                    return null;
                  },
                }), renderLoadMore(vnode)],
            ]),
            m(".modal-footer", [
              m(Button, {
                type: "button",
                class: "btn-secondary",
                onclick: () => closeModal(vnode.attrs.modalId),
              }, "Cancel"),
              m(Button, {
                type: "submit",
                disabled: !canSubmit,
              }, "Copy here"),
            ]),
          ]),
        ]),
      ),
    );
  },
};

export { CopyFsNodeModal };
