import m from "mithril";

/**
 * Render a manually controlled Bootstrap-style dropdown menu for a filter.
 *
 * Bootstrap's dropdown JS is not used in this project; the menu visibility is
 * driven by component state and a document click listener closes open menus.
 */
export const FilterDropdown = {
  oninit(vnode) {
    vnode.state.isOpen = false;
    vnode.state.onDocumentClick = (event) => {
      if (!event.target.closest(`[data-filter-dropdown="${vnode.attrs.label}"]`)) {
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
    const { label, value, options, icons, onSelect, onClear } = vnode.attrs;
    const { isOpen } = vnode.state;
    const selectedLabel = value ? options[value] || value : null;

    return m(".position-relative.me-2.mb-2", {
      "data-filter-dropdown": label,
    }, [
      m(".btn-group", [
        m("button.btn.btn-outline-secondary.dropdown-toggle", {
          type: "button",
          "aria-expanded": String(isOpen),
          style: value && onClear ? { borderTopRightRadius: 0, borderBottomRightRadius: 0 } : null,
          onclick: () => {
            vnode.state.isOpen = !isOpen;
          },
        }, selectedLabel || label),
        value && onClear && m("button.btn.btn-outline-secondary", {
          type: "button",
          "aria-label": `Clear ${label}`,
          style: { borderTopLeftRadius: 0, borderBottomLeftRadius: 0 },
          onclick: onClear,
        }, m("i.fa.fa-times")),
      ]),
      m("ul.dropdown-menu", {
        class: isOpen ? "show" : "",
        style: { top: "100%", left: 0 },
      }, [
        Object.entries(options).map(([key, optionLabel]) => {
          const iconClass = icons?.[key];
          return m("li", m("button.dropdown-item.d-flex.align-items-center", {
            type: "button",
            onclick: () => {
              vnode.state.isOpen = false;
              onSelect(key);
            },
          }, [
            iconClass && m("i.fa.me-2", { class: iconClass }),
            optionLabel,
          ]));
        }),
      ]),
    ]);
  },
};
