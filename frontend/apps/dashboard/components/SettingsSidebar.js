import m from "mithril";
import {
  FILES_DASHBOARD_URL,
  SETTINGS_APPEARANCE_DASHBOARD_URL,
  SETTINGS_SECURITY_DASHBOARD_URL,
  SETTINGS_VIEWER_DASHBOARD_URL,
} from "../constants/endpoints";
import { NavLink } from "@polyfile/core/ui-kit/navlink";

/**
 * Settings sections shown in the settings sidebar.
 *
 * The order matches the index page and the mobile top bar: security first,
 * appearance second, viewer third. `id` doubles as the active-section key so a view can tell
 * which link is current without comparing URLs by hand.
 */
export const SETTINGS_SECTIONS = [
  {
    id: "security",
    name: "Security",
    url: SETTINGS_SECURITY_DASHBOARD_URL,
    icon: "fa-shield-halved",
    description: "Sharing permissions and blocked users.",
  },
  {
    id: "appearance",
    name: "Appearance",
    url: SETTINGS_APPEARANCE_DASHBOARD_URL,
    icon: "fa-palette",
    description: "Light, dark or follow the system theme.",
  },
  {
    id: "viewer",
    name: "Viewer",
    url: SETTINGS_VIEWER_DASHBOARD_URL,
    icon: "fa-image",
    description: "How the image viewer loads media.",
  },
];

/**
 * Sidebar of the `/settings` pages: back to files plus the section list.
 *
 * Desktop only (`d-none d-md-flex`) and deliberately without upload/create/
 * search actions - settings pages are not a file mode.
 */
export const SettingsSidebar = {
  /** Back to the file manager, styled like a nav item rather than a button. */
  renderBackLink() {
    return m("button.btn.btn-link.text-body-emphasis.text-start.p-0.mb-3[type=button][aria-label=Back to files]", {
      // `path: ""` builds the clean root URL (`/files`); passing the pattern
      // without params would set a literal `/files:path...` href.
      onclick: () => m.route.set(FILES_DASHBOARD_URL, { path: "" }),
    }, [
      m("i.fa.fa-arrow-left.me-2[aria-hidden=true]"),
      m("span.fs-5", "Files"),
    ]);
  },

  renderSection(section, activeId) {
    const isActive = activeId === section.id;

    return m("li.nav-item", { key: section.id }, m(NavLink, {
      // All sections are app routes; keep clicks inside the SPA.
      internal: true,
      href: section.url,
      class: isActive ? "bg-primary-subtle text-primary-emphasis" : "",
    }, [
      m("i.fa", { class: `${section.icon} me-2[aria-hidden=true]` }),
      m("span", section.name),
    ]));
  },

  view(vnode) {
    const { activeId } = vnode.attrs;
    const items = SETTINGS_SECTIONS.map((section) => this.renderSection(section, activeId));

    return m(".settings-sidebar vh-100 overflow-y-auto p-3 d-none d-md-flex flex-column border-end bg-body", [
      this.renderBackLink(),
      m("hr"),
      m("ul.nav.nav-pills.flex-column.mb-auto", items),
      m("p.text-body-tertiary.small.mt-auto.mb-0", "Polyfile"),
    ]);
  },
};
