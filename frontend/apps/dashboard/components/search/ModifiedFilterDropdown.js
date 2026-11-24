import m from "mithril";
import { SearchFsNodeList } from "../../services/SearchFsNodeList";
import { MODIFIED_PRESETS } from "../../constants/search";

const MODIFIED_LABELS = {
  [MODIFIED_PRESETS.TODAY]: "Today",
  [MODIFIED_PRESETS.LAST_7_DAYS]: "Last 7 days",
  [MODIFIED_PRESETS.LAST_30_DAYS]: "Last 30 days",
  [MODIFIED_PRESETS.THIS_YEAR]: "This year",
  [MODIFIED_PRESETS.LAST_YEAR]: "Last year",
  [MODIFIED_PRESETS.CUSTOM]: "Custom range",
};

/**
 * Modified date filter with an inline custom-range form inside the dropdown.
 *
 * Clicking "Custom range" replaces the preset list with a date form; a back
 * button returns to the preset list. This matches the Google Docs pattern.
 */
export const ModifiedFilterDropdown = {
  oninit(vnode) {
    vnode.state.isOpen = false;
    vnode.state.viewMode = "presets";
    vnode.state.customAfter = SearchFsNodeList.modifiedAfter || "";
    vnode.state.customBefore = SearchFsNodeList.modifiedBefore || "";
    vnode.state.onDocumentClick = (event) => {
      if (!event.target.closest('[data-filter-dropdown="Modified"]')) {
        vnode.state.isOpen = false;
        vnode.state.viewMode = "presets";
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

  openCustom(vnode) {
    vnode.state.viewMode = "custom";
    vnode.state.customAfter = SearchFsNodeList.modifiedAfter || "";
    vnode.state.customBefore = SearchFsNodeList.modifiedBefore || "";
  },

  backToPresets(vnode) {
    vnode.state.viewMode = "presets";
  },

  applyCustom(vnode) {
    vnode.state.isOpen = false;
    vnode.state.viewMode = "presets";
    const { onCustomSelect } = vnode.attrs;
    onCustomSelect(vnode.state.customAfter, vnode.state.customBefore);
  },

  cancelCustom(vnode) {
    vnode.state.viewMode = "presets";
  },

  renderPresets(vnode) {
    const { onSelect } = vnode.attrs;
    return Object.entries(MODIFIED_LABELS).map(([key, optionLabel]) => {
      const isCustom = key === MODIFIED_PRESETS.CUSTOM;
      return m("li", m("button.dropdown-item.d-flex.justify-content-between.align-items-center", {
        type: "button",
        onclick: () => {
          if (isCustom) {
            this.openCustom(vnode);
          } else {
            vnode.state.isOpen = false;
            onSelect(key);
          }
        },
      }, [
        optionLabel,
        isCustom && m("i.fa.fa-chevron-right.ms-2"),
      ]));
    });
  },

  renderCustomForm(vnode) {
    const { customAfter, customBefore } = vnode.state;
    return [
      m("li", m("button.dropdown-item", {
        type: "button",
        onclick: () => this.backToPresets(vnode),
      }, [
        m("i.fa.fa-chevron-left.me-2"),
        "Custom range",
      ])),
      m("li", m("hr.dropdown-divider")),
      m("li.px-3.py-2", [
        m(".mb-3", [
          m("label.form-label", { for: "modified-after" }, "After"),
          m("input.form-control", {
            id: "modified-after",
            type: "date",
            value: customAfter,
            oninput: (e) => { vnode.state.customAfter = e.target.value; },
          }),
        ]),
        m(".mb-3", [
          m("label.form-label", { for: "modified-before" }, "Before"),
          m("input.form-control", {
            id: "modified-before",
            type: "date",
            value: customBefore,
            oninput: (e) => { vnode.state.customBefore = e.target.value; },
          }),
        ]),
        m(".d-flex.justify-content-end.gap-2", [
          m("button.btn.btn-outline-secondary.btn-sm", {
            type: "button",
            onclick: () => this.cancelCustom(vnode),
          }, "Cancel"),
          m("button.btn.btn-primary.btn-sm", {
            type: "button",
            onclick: () => this.applyCustom(vnode),
          }, "Apply"),
        ]),
      ]),
    ];
  },

  view(vnode) {
    const { value, onClear } = vnode.attrs;
    const { isOpen, viewMode } = vnode.state;
    const selectedLabel = value ? MODIFIED_LABELS[value] || value : null;

    return m(".position-relative.me-2.mb-2", {
      "data-filter-dropdown": "Modified",
    }, [
      m(".btn-group", [
        m("button.btn.btn-outline-secondary.dropdown-toggle", {
          type: "button",
          "aria-expanded": String(isOpen),
          style: value && onClear ? { borderTopRightRadius: 0, borderBottomRightRadius: 0 } : null,
          onclick: () => {
            vnode.state.isOpen = !isOpen;
          },
        }, selectedLabel || "Modified"),
        value && m("button.btn.btn-outline-secondary", {
          type: "button",
          "aria-label": "Clear modified filter",
          style: { borderTopLeftRadius: 0, borderBottomLeftRadius: 0 },
          onclick: onClear,
        }, m("i.fa.fa-times")),
      ]),
      m("ul.dropdown-menu", {
        class: isOpen ? "show" : "",
        style: { top: "100%", left: 0, minWidth: "280px" },
      }, viewMode === "custom"
        ? this.renderCustomForm(vnode)
        : this.renderPresets(vnode)),
    ]);
  },
};
