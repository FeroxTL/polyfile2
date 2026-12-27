import m from "mithril";
import { SettingsShell } from "../components/SettingsShell";
import { loadOriginalOnZoom, saveOriginalOnZoom } from "@polyfile/core/utils/imageViewerSettings";

/**
 * Viewer section of `/settings`: device-local preferences for the image viewer.
 *
 * The options live in localStorage (like the file view mode) and take effect
 * on the next viewer open; no request is made, so there is nothing to save or
 * roll back.
 */
export const ViewerSettingsDashboardView = {
  oninit(vnode) {
    vnode.state.loadOriginalOnZoom = loadOriginalOnZoom();
  },

  view(vnode) {
    const { state } = vnode;
    const id = "load-original-on-zoom";

    return m(SettingsShell, { activeId: "viewer" }, [
      m(".container-fluid.p-3.p-md-4", [
        m("h4.mb-1", "Viewer"),
        m("p.text-body-secondary.mb-4", "How the image viewer fetches media."),

        m(".form-check.form-switch", [
          m("input.form-check-input", {
            type: "checkbox",
            id,
            role: "switch",
            checked: state.loadOriginalOnZoom,
            onchange: (event) => {
              state.loadOriginalOnZoom = event.target.checked;
              saveOriginalOnZoom(state.loadOriginalOnZoom);
            },
          }),
          m("label.form-check-label", { for: id }, [
            m("div.fw-semibold", "Load the original when zoomed in"),
            m("small.text-body-secondary",
              "Once zoomed past the largest preview, fetch the full-size image " +
              "instead of upscaling the preview. The download continues even if " +
              "you zoom back out."),
          ]),
        ]),
      ]),
    ]);
  },
};