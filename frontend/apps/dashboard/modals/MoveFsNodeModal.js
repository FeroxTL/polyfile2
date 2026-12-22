import m from "mithril";

import { FsNodeList } from "@polyfile/core/services/FsNodeList";
import Button from "@polyfile/core/ui-kit/button";
import { Modal, closeModal, showModal } from "@polyfile/core/ui-kit/modal";
import { DashboardFsNode } from "../models/DashboardFsNode";
import { DashboardFsNodeList } from "../services/DashboardFsNodeList";
import { MoveManager } from "../services/MoveManager";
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

export {
  autoLoadDirectories,
  canAutoLoadDirectories,
  getBreadcrumbItems,
  getDirectories,
  getTargetId,
  loadDirectory,
  loadMoreDirectories,
} from "./destinationPicker";

/**
 * "Move to" dialog: picks one destination for the selection and hands it to the
 * move queue. Progress and per-item errors live in the shared task monitor
 * (the docked panel on desktop, the queue modal on mobile), not in this picker.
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
 * A move into a node's own parent is a no-op and is hidden here; descendant
 * checks stay on the backend.
 *
 * @param {Object} vnode - Modal vnode.
 * @returns {boolean} True when "Move here" can be submitted.
 */
export const canMoveHere = (vnode) => {
  if (vnode.state.loading || vnode.state.fsNodeList.current === null) {
    return false;
  }
  const targetId = getTargetId(vnode);
  // Moving a node into itself is never valid.
  if (vnode.state.selectedNodes.some((node) => node.id === targetId)) {
    return false;
  }
  // A no-op for every selected node disables submit.
  return vnode.state.selectedNodes.some(
    (node) => (node.parent_id ?? null) !== targetId,
  );
};

/**
 * Queue the selection and close the picker.
 *
 * Progress lives in the same monitor as uploads and copies: the docked panel
 * on desktop, the monitor modal on mobile. Both are driven by `MoveManager`,
 * so nothing is duplicated per move.
 *
 * @param {Object} vnode - Modal vnode.
 * @returns {void}
 */
export const enqueueMove = (vnode) => {
  if (!canMoveHere(vnode)) {
    return;
  }
  MoveManager.enqueue(vnode.state.selectedNodes, getTargetId(vnode));
  closeModal(vnode.attrs.modalId);
  if (!isDockedMonitorVisible()) {
    showModal(UploadMonitorModal, { manager: MoveManager });
  }
};

const MoveFsNodeModal = {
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
    const title = count === 1 ? `Move "${selectedNodes[0].name}"` : `Move ${count} items`;
    const canSubmit = canMoveHere(vnode);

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
                enqueueMove(vnode);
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
                ". The originals are removed from their current location.",
              ]),
              renderBreadcrumbs(vnode),
              vnode.state.loading
                ? m(".text-muted", "Loading…")
                : [renderDirectories(vnode, {
                  isRowDisabled: (directory) => {
                    if (selectedNodes.some((node) => node.id === directory.id)) {
                      return "Cannot move a directory into itself";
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
              }, "Move here"),
            ]),
          ]),
        ]),
      ),
    );
  },
};

export { MoveFsNodeModal };