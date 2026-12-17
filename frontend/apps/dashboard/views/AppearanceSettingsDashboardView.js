import m from "mithril";
import { apiRequest } from "@polyfile/core/services/apiRequest";
import { getApiErrorDetail } from "../modals/Errors";
import { API_V1_ME_APPEARANCE } from "../constants/endpoints";
import { SettingsShell } from "../components/SettingsShell";
import {
  COLOR_MODE_AUTO,
  COLOR_MODE_DARK,
  COLOR_MODE_LIGHT,
  ThemeManager,
} from "@polyfile/core/services/ThemeManager";

/**
 * Appearance section of `/settings`: the color mode the user chose.
 *
 * Every option is applied locally first (`ThemeManager.setMode`) so the page
 * repaints instantly, then persisted with a PATCH. A rejected response reverts
 * the local mode, otherwise the UI would keep lying about what was saved.
 */
const THEME_OPTIONS = [
  {
    id: COLOR_MODE_LIGHT,
    icon: "fa-sun",
    label: "Light",
    description: "Always use the light color scheme.",
  },
  {
    id: COLOR_MODE_DARK,
    icon: "fa-moon",
    label: "Dark",
    description: "Always use the dark color scheme.",
  },
  {
    id: COLOR_MODE_AUTO,
    icon: "fa-circle-half-stroke",
    label: "Auto (follow system)",
    description: "Match whatever your operating system is currently using.",
  },
];

export const AppearanceSettingsDashboardView = {
  oninit(vnode) {
    vnode.state.settings = null;
    vnode.state.isLoading = true;
    vnode.state.isSaving = false;
    vnode.state.error = null;
    this.loadSettings(vnode);
  },

  async loadSettings(vnode) {
    vnode.state.isLoading = true;
    vnode.state.error = null;
    try {
      vnode.state.settings = await apiRequest(API_V1_ME_APPEARANCE, { method: "GET" });
    } catch (error) {
      vnode.state.error = getApiErrorDetail(error);
    } finally {
      vnode.state.isLoading = false;
      m.redraw();
    }
  },

  async saveColorMode(vnode, mode) {
    const { state } = vnode;
    if (state.isSaving || !state.settings || mode === state.settings.color_mode) {
      return;
    }

    state.isSaving = true;
    state.error = null;
    // Optimistic: repaint with the new theme right away, roll back on failure.
    ThemeManager.setMode(mode);
    try {
      state.settings = await apiRequest(API_V1_ME_APPEARANCE, {
        method: "PATCH",
        body: { color_mode: mode },
      });
    } catch (error) {
      state.error = getApiErrorDetail(error);
      ThemeManager.setMode(state.settings.color_mode);
    } finally {
      state.isSaving = false;
      m.redraw();
    }
  },

  renderOption(vnode, option) {
    const { state } = vnode;
    const id = `color-mode-${option.id}`;

    return m(".form-check.mb-3", [
      m("input.form-check-input", {
        type: "radio",
        name: "color-mode",
        id,
        value: option.id,
        checked: state.settings?.color_mode === option.id,
        disabled: state.isSaving,
        onchange: () => this.saveColorMode(vnode, option.id),
      }),
      m("label.form-check-label.d-flex", { for: id }, [
        m("i.fa", { class: `${option.icon} me-2[aria-hidden=true]` }),
        m("div", [m("div.fw-semibold", option.label), m("small.text-body-secondary", option.description)]),
      ]),
    ]);
  },

  view(vnode) {
    const { state } = vnode;

    return m(SettingsShell, { activeId: "appearance" }, [
      m(".container-fluid.p-3.p-md-4", [
        m("h4.mb-1", "Appearance"),
        m("p.text-body-secondary.mb-4", "Pick how the interface looks."),

        state.isLoading && m("p.text-body-secondary.mb-0", "Loading\u2026"),
        state.error && m(".alert.alert-danger.py-2.px-3[role=alert]", state.error),
        !state.isLoading && state.settings && [
          ...THEME_OPTIONS.map((option) => this.renderOption(vnode, option)),
          state.isSaving && m("p.text-body-secondary.mb-0", "Saving\u2026"),
        ],
      ]),
    ]);
  },
};
