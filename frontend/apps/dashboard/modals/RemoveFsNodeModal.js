import {
  Modal,
  closeModal,
} from "@polyfile/core/ui-kit/modal";
import { API_V1_FSNODE_BY_ID } from "../constants/endpoints";
import Button from "@polyfile/core/ui-kit/button";
import {Spinner} from "@polyfile/core/ui-kit/spinner";
import {DashboardFsNodeList} from "../services/DashboardFsNodeList";
import {FavoriteList} from "../services/FavoriteList";
import { getApiErrorDetail } from "./Errors";
import m from "mithril";
import { apiRequest } from "@polyfile/core/services/apiRequest";


const sendRequest = (vnode) => {
  vnode.state.error = null;
  if (!vnode.state.removeList || vnode.state.removeList.length === 0) {
    return Promise.resolve();
  }

  const permanent = Boolean(vnode.state.permanent);

  vnode.state.loading = true;

  // Delete by UUID: permanent items get 202 Accepted, trashed items 200.
  const requests = vnode.state.removeList.map((item) =>
    apiRequest(m.buildPathname(API_V1_FSNODE_BY_ID, { id: item.id }), {
      method: "DELETE",
      ...(permanent ? { params: { permanent: "true" } } : {}),
    }),
  );

  return Promise.allSettled(requests).then((results) => {
    const rejected = results.find((result) => result.status === "rejected");
    if (rejected) {
      // Keep the modal open and surface the first failure. Drop the entries
      // that succeeded so a retry only resends what is left to remove.
      vnode.state.removeList = vnode.state.removeList.filter(
        (item, index) => results[index].status !== "fulfilled",
      );
      vnode.state.error = rejected.reason;
      return;
    }

    closeModal(vnode.attrs.modalId);
    // Callers that own their own list refresh it here; the dashboard passes no
    // callback and relies on the element filter below instead.
    vnode.attrs.onDone?.();
    // Remove only the successfully deleted items
    const toRemove = new Set(vnode.state.removeList);
    DashboardFsNodeList.elements = DashboardFsNodeList.elements.filter(
      (item) => !toRemove.has(item),
    );
    // Deleted directories may contain favourite descendants.
    FavoriteList.refreshIfLoaded()?.catch(() => null);
  }).finally(() => {
    vnode.state.loading = false;
  });
}

const RemoveFsNodeModalComponent = {
  oninit(vnode) {
    vnode.state.error = null;
    vnode.state.loading = false;
    // Shift+Delete pre-checks the box; the user must still confirm.
    vnode.state.permanent = Boolean(vnode.attrs.permanent);
    // Pages with their own selection pass `items` (already narrowed to the
    // selection); without it the globally selected dashboard nodes are used.
    vnode.state.removeList = vnode.attrs.items
      ?? DashboardFsNodeList.elements.filter(item => item.selected);
  },

  view(vnode) {
    const permanent = Boolean(vnode.state.permanent);
    const count = vnode.state.removeList.length;
    const label = permanent ? "Delete permanently" : "Move to Trash";

    return (
      m(Modal, vnode.attrs,
        m(".modal-dialog",
          m(".modal-content", [
            m(Modal.modalHeader, {title: "Remove?", ...vnode.attrs}),
            m("form.has-validation", {
              onsubmit: (e) => {
                e.preventDefault();
                return sendRequest(vnode);
              },
            }, [
              m(".modal-body", [
                vnode.state.error && m(".alert alert-danger", getApiErrorDetail(vnode.state.error)),
                permanent
                  ? m("p", `${count === 1 ? "This item" : "These items"} will be deleted immediately and forever. ` +
                      "Items already in the Trash will stay in the Trash. This cannot be undone.")
                  : m("p", `${count === 1 ? "This item" : "These items"} will be moved to the Trash ` +
                      "and kept for 30 days. You can restore them later."),
                m(".form-check", [
                  m("input.form-check-input[type=checkbox][id=permanent-delete]", {
                    checked: permanent,
                    onchange: (e) => { vnode.state.permanent = e.target.checked; },
                  }),
                  m("label.form-check-label[for=permanent-delete]", "Delete permanently, bypassing the Trash"),
                ]),
              ]),
              m(".modal-footer", [
                // Focus Cancel for the pre-checked permanent case so a stray
                // Enter cannot confirm the irreversible action.
                m(Button, { type: "button", class: "btn-secondary", autofocus: permanent,
                  onclick: () => {closeModal(vnode.attrs.modalId)}}, "Cancel"),
                m(Button,
                  {
                    type: "submit",
                    class: permanent ? "btn-danger" : "btn-primary",
                    disabled: vnode.state.loading,
                  },
                  // Spinner goes before the label; see AGENTS.md §7.
                  [vnode.state.loading && m(Spinner, {class: "spinner-border-sm me-1"}), label]),
              ]),
            ]),
          ])
        )
      )
    )
  }
};

export { RemoveFsNodeModalComponent, sendRequest as sendRemoveFsNodesRequest };
