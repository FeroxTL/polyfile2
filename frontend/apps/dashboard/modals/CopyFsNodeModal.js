import m from "mithril";

import { Modal, closeModal } from "../bootstrap/modal";
import { DashboardFsNodeList } from "../services/DashboardFsNodeList";
import { getApiErrorDetail } from "./Errors";

/**
 * Confirmation-free copy dialog: duplicates the selected node (with its
 * subtree) into the user's root. Shared folder links are not copied.
 */

const sendRequest = (vnode) => {
  vnode.state.error = null;
  const { fsNode } = vnode.state;
  if (!fsNode) {
    return Promise.resolve();
  }

  return DashboardFsNodeList.copyFsNode(fsNode).then(
    () => {
      closeModal(vnode.attrs.modalId);
    },
    (error) => {
      vnode.state.error = error;
    },
  );
};

const CopyFsNodeModal = {
  oninit(vnode) {
    vnode.state.error = null;
    vnode.state.fsNode = vnode.attrs.fsNode
      || DashboardFsNodeList.elements.find((item) => item.selected)
      || null;
  },

  view(vnode) {
    const { fsNode } = vnode.state;

    return (
      m(Modal, vnode.attrs,
        m(".modal-dialog",
          m(".modal-content", [
            m(Modal.modalHeader, {
              title: fsNode ? `Copy "${fsNode.name}"` : "Copy",
              ...vnode.attrs,
            }),
            m("form.has-validation", {
              onsubmit: (e) => {
                e.preventDefault();
                return sendRequest(vnode);
              },
            }, [
              m(".modal-body", [
                vnode.state.error && m(
                  ".alert.alert-danger",
                  getApiErrorDetail(vnode.state.error),
                ),
                m("p", fsNode
                  ? `A copy of ${fsNode.name} (with its contents) will be placed in your root directory. The original stays where it is.`
                  : "Nothing is selected."),
              ]),
              m(".modal-footer", [
                m("button.btn.btn-secondary[type=button]", {
                  onclick: () => closeModal(vnode.attrs.modalId),
                }, "Cancel"),
                m("button.btn.btn-primary[type=submit]", {
                  disabled: !fsNode,
                }, "Copy"),
              ]),
            ]),
          ])
        )
      )
    );
  },
};

export { CopyFsNodeModal, sendRequest as sendCopyFsNodeRequest };
