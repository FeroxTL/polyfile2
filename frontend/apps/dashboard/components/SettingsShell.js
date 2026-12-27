import m from "mithril";
import { FILES_DASHBOARD_URL, SETTINGS_DASHBOARD_URL } from "../constants/endpoints";
import { ModalsAndBackdrop } from "@polyfile/core/ui-kit/modal";
import { SETTINGS_SECTIONS, SettingsSidebar } from "./SettingsSidebar";

/**
 * Layout of the `/settings` pages instead of {@link DashboardShell}.
 *
 * The file-manager chrome (upload, create folder, search, quota, docked upload
 * monitors) is deliberately absent: settings are not a file mode, and showing
 * it would suggest actions that do nothing here. On small screens the sidebar
 * collapses into a compact top bar carrying only "Back to files".
 */
export const SettingsShell = {
  /** Below `md` the sidebar is hidden, so the header takes over its job. */
  renderMobileHeader(activeId) {
    const section = SETTINGS_SECTIONS.find((s) => s.id === activeId);
    // On a section page "back" climbs one level to the settings index; only the
    // index itself leaves settings for the file manager.
    const backTo = section ? SETTINGS_DASHBOARD_URL : FILES_DASHBOARD_URL;

    return m("nav.navbar.bg-body.border-bottom.d-md-none", [
      m("button.btn.btn-link.p-0.text-body-emphasis[type=button]", {
        "aria-label": section ? "Back to settings" : "Back to files",
        // `path: ""` builds the clean root URL (`/files`); without it Mithril
        // would set a literal `/files:path...` href instead.
        onclick: () => m.route.set(backTo, section ? null : { path: "" }),
      }, [m("i.fa.fa-arrow-left[aria-hidden=true]")]),
      m("span.navbar-brand.ms-2.mb-0.text-truncate", section ? section.name : "Settings"),
    ]);
  },

  view(vnode) {
    const { activeId } = vnode.attrs;

    return [
      m(".d-flex.w-100", [
        m(SettingsSidebar, { activeId }),
        m(".flex-grow-1.vh-100.overflow-y-auto.bg-body", [
          this.renderMobileHeader(activeId),
          vnode.children,
        ]),
      ]),
      m(ModalsAndBackdrop),
    ];
  },
};
