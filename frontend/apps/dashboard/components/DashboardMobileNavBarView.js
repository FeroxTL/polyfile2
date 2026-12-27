import m from "mithril";
import { NavLink } from "@polyfile/core/ui-kit/navlink";
import { Offcanvas } from "@polyfile/core/ui-kit/offcanvas";
import { DashboardFsNodeList } from "../services/DashboardFsNodeList";
import { uploadFile } from "../modals/Uploader";
import { showModal } from "@polyfile/core/ui-kit/modal";
import { CreateDirectoryModal } from "../modals/CreateDirectoryModal";
import { UploadMonitorModal } from "../modals/UploadMonitor";
import { UploadManager } from "../services/UploadManager";
import { QuotaIndicator } from "./QuotaWidget";
import { apiRequest } from "@polyfile/core/services/apiRequest";
import {
  API_V1_LOGOUT,
  DEFAULT_ROOT_URL,
  SEARCH_DASHBOARD_URL,
  SETTINGS_DASHBOARD_URL,
} from "../constants/endpoints";

/**
 * Color for the mobile action group, mirroring the states of the monitor header.
 *
 * A finished queue is tinted only while its monitor is open, so closing the
 * modal drops back to the default color. An error keeps its red tint even after
 * the modal is dismissed, because something still needs attention. Jobs are never
 * cleared on close, so a dismissed queue can be reopened from this button.
 */
const uploadQueueStateClass = () => {
  if (UploadManager.status === "failed") {
    return "upload-queue--danger";
  }
  return UploadManager.visible && UploadManager.status === "done"
    ? "upload-queue--success"
    : "";
};

const logout = () => {
  apiRequest(API_V1_LOGOUT, { method: "POST" })
    .then(() => { window.location.href = "/"; })
    .catch((error) => {
      // eslint-disable-next-line no-console
      console.error("Logout failed", error);
    });
};

// Navbar on the top - only for mobile (xs) devices
export const DashboardMobileNavBarView = {
  oninit(vnode) {
    vnode.state.open = false;
  },

  view(vnode) {
    const { state, attrs } = vnode;
    const { canWrite } = DashboardFsNodeList;
    const readOnlyHint = canWrite ? null : "This folder is read-only";

    return [
      m("nav.navbar.bg-body.border-bottom.d-md-none", [
        m(m.route.Link, { href: DEFAULT_ROOT_URL, class: "navbar-brand" }, "Polyfile"),
        m(".d-flex.align-items-center.ms-auto", [
          m(".btn-group.me-2[role=group][aria-label=File actions]", {
            class: uploadQueueStateClass(),
          }, [
            m("label.btn.btn-outline-primary[aria-label=Upload files]", {
              class: canWrite ? "" : "disabled",
              title: readOnlyHint,
            }, [
              m("span.fa.fa-upload[aria-hidden=true]"),
              m("span.d-none.d-sm-inline.ms-1", "Upload"),
              m("input.visually-hidden", {
                type: "file",
                multiple: true,
                disabled: !canWrite,
                tabindex: canWrite ? null : "-1",
                onchange: uploadFile,
              }),
            ]),
            m("button.btn.btn-outline-primary[type=button][aria-label=Upload queue]", {
              onclick: () => showModal(UploadMonitorModal),
            }, [
              m("span.fa.fa-list[aria-hidden=true]"),
              UploadManager.activeCount > 0
                && m("span.badge.ms-1", {
                  class: UploadManager.status === "failed" ? "text-bg-danger" : "text-bg-primary",
                }, UploadManager.activeCount),
            ]),
          ]),
          m("button.btn.btn-outline-secondary.me-2[type=button][aria-label=Create folder]", {
            class: canWrite ? "" : "disabled",
            disabled: !canWrite,
            title: readOnlyHint,
            onclick: () => showModal(CreateDirectoryModal),
          }, [
            m("span.fa.fa-folder-plus[aria-hidden=true]"),
            m("span.d-none.d-sm-inline.ms-1", "Create"),
          ]),
          m("a.btn.btn-outline-secondary.me-2[aria-label=Search]", {
            href: SEARCH_DASHBOARD_URL,
            onclick: (event) => {
              event.preventDefault();
              m.route.set(SEARCH_DASHBOARD_URL);
            },
          }, m("span.fa.fa-search[aria-hidden=true]")),
          m(QuotaIndicator),
          m("button[type=button][aria-label=Toggle navigation].navbar-toggler", {
            "aria-controls": "mobile-navbar",
            "aria-expanded": String(state.open),
            onclick: () => { state.open = !state.open },
          }, m("span.navbar-toggler-icon")),
        ]),
      ]),
      m(Offcanvas, {
        id: "mobile-navbar",
        title: "Polyfile",
        placement: "end",
        open: state.open,
        onclose: () => { state.open = false; },
      }, m(".d-flex.flex-column.h-100", [
        m("ul.navbar-nav", {
          onclick: () => { state.open = false; },
        }, [
          (attrs.items || []).map((item) => (
            m("li.nav-item", { key: item.id }, m(NavLink, {
              class: attrs.activeId === item.id ? "active" : "",
              // Every entry is an app route except the Django admin page.
              internal: item.id !== "admin",
              href: item.url,
            }, [
              item.icon && m("i.fa", { class: `${item.icon} me-2` }),
              m("span", item.name),
            ]))
          ))
        ]),
        m("ul.navbar-nav.mt-auto.pt-3.border-top", [
          m("li.nav-item", {
            onclick: () => { state.open = false; },
          }, m(NavLink, {
            internal: true,
            href: SETTINGS_DASHBOARD_URL,
            class: attrs.activeId === "settings" ? "active" : "",
          }, [
            m("i.fa.fa-gear.me-2[aria-hidden=true]"),
            m("span", "Settings"),
          ])),
          m("li.nav-item", m("button.nav-link.w-100.text-start.text-danger[type=button]", {
            onclick: logout,
          }, [
            m("i.fa.fa-right-from-bracket.me-2[aria-hidden=true]"),
            m("span", "Logout"),
          ])),
        ]),
      ])),
    ];
  }
};
