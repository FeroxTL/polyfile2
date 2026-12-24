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
 */
export const FileViewModeControl = {
  view() {
    const current = loadFileViewMode();

    return m("div.btn-group.btn-group-sm", {
      role: "group",
      "aria-label": "View",
    }, FILE_VIEW_MODES.map((mode) => m("button", {
      type: "button",
      class: `btn btn-outline-secondary${mode === current ? " active" : ""}`,
      title: MODE_LABELS[mode],
      "aria-label": MODE_LABELS[mode],
      "aria-pressed": mode === current ? "true" : "false",
      onclick: () => {
        saveFileViewMode(mode);
        m.redraw();
      },
    }, m("i.fa", {
      class: MODE_ICONS[mode],
      "aria-hidden": "true",
    }))));
  },
};
