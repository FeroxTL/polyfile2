import { DashboardFsNodeList } from "../services/DashboardFsNodeList";
import {
  Modal,
  closeModal,
} from "@polyfile/core/ui-kit/modal";
import Button from "@polyfile/core/ui-kit/button";
import { Spinner } from "@polyfile/core/ui-kit/spinner";
import { Input } from "@polyfile/core/ui-kit/input";
import { getFsNodeNameErrors } from "@polyfile/core/utils/validation";
import { getApiErrorDetail } from "./Errors";
import { Quota, isQuotaError } from "../services/Quota";
import m from "mithril";
import stream from "mithril/stream";

const RESPONSE_BAD_REQUEST = 400;
const RESPONSE_SERVER_ERROR = 500;

const validateValue = (vnode) => {
  vnode.state.fieldErrors = getFsNodeNameErrors(vnode.state.valueStream());
};

const sendRequest = (vnode) => {
  vnode.state.error = null;
  validateValue(vnode);

  if (vnode.state.fieldErrors.length) {
    return Promise.resolve();
  }

  // "Upload as…" reuses this prompt for a file still in flight, so the new
  // name goes to the queue manager instead of the rename API.
  if (typeof vnode.attrs.onConfirm === "function") {
    vnode.attrs.onConfirm(vnode.state.valueStream());
    closeModal(vnode.attrs.modalId);
    return Promise.resolve();
  }

  if (vnode.state.valueStream() === vnode.state.fsNode.name) {
    return Promise.resolve();
  }

  // Only the API path makes a request; prompt mode and early exits never load.
  vnode.state.loading = true;

  return DashboardFsNodeList.renameFsNode(
    vnode.state.fsNode,
    vnode.state.valueStream(),
  ).then(() => {
    closeModal(vnode.attrs.modalId);
  }, (error) => {
    if (isQuotaError(error)) {
      Quota.refresh();
    }
    if (error.code >= RESPONSE_BAD_REQUEST && error.code < RESPONSE_SERVER_ERROR) {
      vnode.state.fieldErrors = [getApiErrorDetail(error)];
    } else {
      vnode.state.error = error;
    }
  }).finally(() => {
    vnode.state.loading = false;
  });
};

const RenameFsNodeModal = {
  oninit(vnode) {
    vnode.state.fsNode = vnode.attrs.fsNode
      || DashboardFsNodeList.elements.find((item) => item.selected)
      || null;
    vnode.state.valueStream = stream(
      vnode.attrs.name ?? vnode.state.fsNode?.name ?? "",
    );
    vnode.state.fieldErrors = [];
    vnode.state.error = null;
    vnode.state.loading = false;
  },

  view(vnode) {
    const { fsNode } = vnode.state;
    const value = vnode.state.valueStream();
    const isPrompt = typeof vnode.attrs.onConfirm === "function";
    // A prompt names an upload in flight, so there is no node to compare with.
    const canSubmit = getFsNodeNameErrors(value).length === 0
      && (isPrompt || (Boolean(fsNode) && value !== fsNode.name));

    return (
      m(Modal, vnode.attrs,
        m(".modal-dialog",
          m(".modal-content", [
            m(Modal.modalHeader, { title: "Rename", ...vnode.attrs }),
            m("form.has-validation", {
              onsubmit: (e) => {
                e.preventDefault();
                if (canSubmit) {
                  sendRequest(vnode);
                }
              },
            }, [
              m(".modal-body", [
                vnode.state.error && m(".alert alert-danger", getApiErrorDetail(vnode.state.error)),
                m(".mb-3",
                  m(Input, {
                    stream: vnode.state.valueStream,
                    required: true,
                    autofocus: true,
                    selectOnFocus: true,
                    errors: vnode.state.fieldErrors.filter(Boolean),
                    oninput: () => validateValue(vnode),
                  }),
                ),
              ]),
              m(".modal-footer", [
                m(Button, {
                  type: "button",
                  class: "btn-secondary",
                  onclick: () => closeModal(vnode.attrs.modalId),
                }, "Cancel"),
                // Spinner goes before the label; see AGENTS.md §7.
                m(
                  Button,
                  {
                    type: "submit",
                    disabled: !canSubmit || Boolean(vnode.state.loading),
                  },
                  [
                    vnode.state.loading && m(Spinner, {class: "spinner-border-sm me-1"}),
                    vnode.attrs.confirmLabel ?? "Rename",
                  ],
                ),
              ]),
            ]),
          ]),
        ),
      )
    );
  },
};

export { RenameFsNodeModal, sendRequest as sendRenameFsNodeRequest };
