import m from "mithril";
import { CreateDirectoryModal } from "./modals/CreateDirectoryModal";
import { NavLink } from "@polyfile/core/ui-kit/navlink";
import { Collapse } from "@polyfile/core/ui-kit/collapse";
import {showModal} from "@polyfile/core/ui-kit/modal";
import { uploadFile } from "./modals/Uploader";
import { DashboardFsNodeList } from "./services/DashboardFsNodeList";
import {
  API_V1_LOGOUT,
  DEFAULT_ROOT_URL,
  SEARCH_DASHBOARD_URL,
  SETTINGS_APPEARANCE_DASHBOARD_URL,
} from "./constants/endpoints";
import { QuotaWidget } from "./components/QuotaWidget";
import { FavoriteSection } from "./components/FavoriteSection";
import Button from "@polyfile/core/ui-kit/button";
import { apiRequest } from "@polyfile/core/services/apiRequest";


const SidebarProfileAccordion = {
  oninit(vnode) {
    vnode.state.show = false;
  },

  view(vnode) {
    return (
      m(".accordion",
        m(".accordion-item", [
          m("h2.accordion-header", {
              "aria-expanded": String(vnode.state.show),
            }, m("button.accordion-button[type=button][aria-controls=profileAccordion]", {
              class: vnode.state.show ? "" : "collapsed",
              onclick: () => { vnode.state.show = !vnode.state.show }
            }, "Account")
          ),
          m(Collapse, {
              collapsed: !vnode.state.show,
              id: "profileAccordion",
              class: "accordion-collapse",
            }, m("div", [
              m("ul.list-group list-group-flush", [
                // Deep link into the settings area: landing on Appearance means
                // Security is one click away in the settings sidebar, without
                // making users pick a section first.
                m("li.list-group-item", m(NavLink, {
                  href: SETTINGS_APPEARANCE_DASHBOARD_URL,
                  internal: true,
                }, "Settings")),
                m("li.list-group-item", m(Button, {
                  selector: "button",
                  class: "nav-link text-danger",
                  onclick: () => {
                    apiRequest(API_V1_LOGOUT, {
                      method: "POST",
                    }).then(() => {
                      window.location.href = "/";
                    }).catch(err => {
                      console.error("Logout failed", err);
                    });
                  },
                }, "Logout")),
              ]),
            ])
          )
        ])
      )
    )
  }
};

// Sidebar on left side of dashboard - only for md width
export const DashboardSideBar = {
  view(vnode) {
    const items = vnode.attrs.items || [];
    const adminItems = items.filter((item) => item.id === "admin");
    const navItems = items.filter((item) => item.id !== "admin");
    const { canWrite } = DashboardFsNodeList;
    const readOnlyHint = canWrite ? null : "This folder is read-only";

    const renderNavItem = (item) => m("li.nav-item", { key: item.id }, m(NavLink, {
      // Every sidebar entry is an app route except the Django admin page.
      internal: item.id !== "admin",
      href: item.url,
      class: vnode.attrs.activeId === item.id ? "bg-primary-subtle text-primary-emphasis" : "",
    }, [
      item.icon && m("i.fa", { class: `${item.icon} me-2` }),
      m("span", item.name),
    ]));

    return (
      m(".app-sidebar vh-100 overflow-y-auto p-3 d-md-flex d-none flex-column border-end bg-body-tertiary", [
        // Title
        m(".d-flex align-items-center justify-content-between mb-3 mb-md-0", [
          m(m.route.Link, {
            href: DEFAULT_ROOT_URL,
            class: "text-body-emphasis text-decoration-none",
          }, m("span.fs-4", "Polyfile")),
          m("button.btn btn-outline-secondary p-1", {
            type: "button",
            "aria-label": "Search",
            title: "Search",
            onclick: () => m.route.set(SEARCH_DASHBOARD_URL),
          }, m("i.fa fa-search")),
        ]),

        // Upload and Create Buttons
        m(".pt-3 border-top", [
          m("label.btn btn-primary w-100 mb-2", {
            class: canWrite ? "" : "disabled",
            title: readOnlyHint,
          }, [
            m("span.fa fa-upload[aria-hidden=true]"), " ", "Upload",
            m("input.visually-hidden w-100[type=file][multiple]", {
              disabled: !canWrite,
              tabindex: canWrite ? null : "-1",
              onchange: uploadFile,
            }),
          ]),
          m("button.btn btn-outline-secondary w-100", {
            class: canWrite ? "" : "disabled",
            disabled: !canWrite,
            title: readOnlyHint,
            onclick: () => showModal(CreateDirectoryModal),
          }, [m("span.fa fa-folder-plus[aria-hidden=true]"), " ", "Create"]),
        ]),

        m("hr"),

        // Navigation Links
        m("ul.nav nav-pills flex-column mb-auto", [
          ...navItems.map(renderNavItem),
          m(FavoriteSection, { key: "favorites" }),
          ...adminItems.map(renderNavItem),
        ]),

        // Compact quota usage, always visible; opens the details modal.
        m(".mt-auto pt-3 border-top", m(QuotaWidget)),

        // Account Menu
        m(".mt-3", m(SidebarProfileAccordion)),
      ])
    );
  }
};
