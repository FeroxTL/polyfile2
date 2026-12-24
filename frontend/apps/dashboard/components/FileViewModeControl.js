import m from "mithril";
import { FILE_VIEW_MODES } from "@polyfile/core/components/FsNodeListView";
import { loadFileViewMode, saveFileViewMode } from "../utils/fileViewMode";

const MODE_LABELS = {
  contents: "List",
  table: "Table",
  tiles: "Tiles",
  icons: "Icons",
  "large-icons": "Large icons",
  "xl-icons": "Extra large icons",
};

const MODE_ICONS = {
  contents: "fa-list",
  table: "fa-table-list",
  tiles: "fa-table-cells-large",
  icons: "fa-table-cells",
  "large-icons": "fa-expand",
  "xl-icons": "fa-maximize",
};

/**
 * View mode switcher for the Files page.
 *
 * The choice is a UI preference: it is persisted to localStorage and read on
 * every render, so no in-memory state is needed.
 *
 * Below md the six-button group collapses into a single dropdown trigger
 * showing the current mode's icon: the group is ~200px wide and its btn-sm
 * buttons are below the 44px tap target. Above md the one-click group is
 * kept. Menu visibility is driven by component state and a document click
 * listener (Bootstrap's dropdown JS is not loaded; same pattern as
 * DashboardActionMoreMenu).
 */
export const FileViewModeControl = {
  oninit(vnode) {
    vnode.state.isOpen = false;
    vnode.state.onDocumentClick = (event) => {
      if (!event.target.closest("[data-view-mode-menu]")) {
        vnode.state.isOpen = false;
        m.redraw();
      }
    };
  },

  oncreate(vnode) {
    document.addEventListener("click", vnode.state.onDocumentClick);
  },

  onremove(vnode) {
    document.removeEventListener("click", vnode.state.onDocumentClick);
  },

  view(vnode) {
    const current = loadFileViewMode();
    const { isOpen } = vnode.state;
    const selectMode = (mode) => {
      saveFileViewMode(mode);
      m.redraw();
    };

    return [
      // Desktop (md+): the original one-click group.
      m("div.btn-group.btn-group-sm.d-none.d-md-flex", {
        role: "group",
        "aria-label": "View",
      }, FILE_VIEW_MODES.map((mode) => m("button", {
        type: "button",
        class: `btn btn-outline-secondary${mode === current ? " active" : ""}`,
        title: MODE_LABELS[mode],
        "aria-label": MODE_LABELS[mode],
        "aria-pressed": mode === current ? "true" : "false",
        onclick: () => {
          selectMode(mode);
        },
      }, m("i.fa", {
        class: MODE_ICONS[mode],
        "aria-hidden": "true",
      })))),
      // Mobile (<md): one trigger + dropdown menu. The menu opens to the
      // right edge: the control sits at the right end of the sort row.
      m("div.position-relative.d-md-none", { "data-view-mode-menu": "" }, [
        m("button.btn.btn-outline-secondary.dropdown-toggle", {
          type: "button",
          "aria-expanded": String(isOpen),
          title: `View: ${MODE_LABELS[current]}`,
          "aria-label": `View: ${MODE_LABELS[current]}`,
          onclick: () => {
            vnode.state.isOpen = !isOpen;
          },
        }, m("i.fa", {
          class: MODE_ICONS[current],
          "aria-hidden": "true",
        })),
        m("ul.dropdown-menu", {
          class: isOpen ? "show" : "",
          style: { top: "100%", right: 0 },
        }, FILE_VIEW_MODES.map((mode) => m("li", m("button", {
          class: `dropdown-item d-flex align-items-center${mode === current ? " active" : ""}`,
          type: "button",
          "aria-current": mode === current ? "true" : null,
          onclick: () => {
            vnode.state.isOpen = false;
            selectMode(mode);
          },
        }, [
          m("i.fa.me-2", {
            class: MODE_ICONS[mode],
            "aria-hidden": "true",
          }),
          MODE_LABELS[mode],
        ])))),
      ]),
    ];
  },
};