import m from "mithril";
import { NavLink } from "@polyfile/core/ui-kit/navlink";
import { SETTINGS_SECTIONS } from "../components/SettingsSidebar";
import { SettingsShell } from "../components/SettingsShell";

/**
 * Index of the `/settings` pages: one row per section.
 *
 * Desktop reaches sections through {@link SettingsSidebar}, so this page
 * matters mainly for small screens, where the sidebar is hidden and there is no
 * other way to pick a section. The rows are plain links plus the section icon.
 */
export const SettingsIndexView = {
  renderSectionRow(section) {
    return m("li.list-group-item.p-0", { key: section.id }, m(NavLink, {
      // Both sections are app routes; keep clicks inside the SPA.
      internal: true,
      href: section.url,
      class: "d-flex.align-items-center.gap-2.py-3.px-4",
    }, [
      m("i.fa", { class: `${section.icon} me-1[aria-hidden=true]` }),
      m("div.flex-grow-1", [m("div.fw-semibold", section.name), m("small.text-body-secondary", section.description)]),
      m("i.fa.fa-chevron-right.text-body-tertiary[aria-hidden=true]"),
    ]));
  },

  view() {
    const rows = SETTINGS_SECTIONS.map((section) => this.renderSectionRow(section));

    return m(SettingsShell, {}, [
      m(".container-fluid.p-3.p-md-4", [
        m("h4.mb-1", "Settings"),
        m("p.text-body-secondary.mb-4", "Choose a section to configure."),
        m("ul.list-group", rows),
      ]),
    ]);
  },
};
