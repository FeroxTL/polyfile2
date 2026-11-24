import m from "mithril";
import {
  MIME_GROUPS,
  NODE_TYPES,
} from "../../constants/search";

const TYPE_LABELS = {
  [NODE_TYPES.FILE]: "Files",
  [NODE_TYPES.DIRECTORY]: "Directories",
};

const TYPE_ICONS = {
  [NODE_TYPES.FILE]: "fa-file",
  [NODE_TYPES.DIRECTORY]: "fa-folder",
};

const MIME_GROUP_LABELS = {
  [MIME_GROUPS.DOCUMENTS]: "Documents",
  [MIME_GROUPS.SPREADSHEETS]: "Spreadsheets",
  [MIME_GROUPS.PRESENTATIONS]: "Presentations",
  [MIME_GROUPS.IMAGES]: "Images",
  [MIME_GROUPS.AUDIO]: "Audio",
  [MIME_GROUPS.VIDEO]: "Video",
  [MIME_GROUPS.ARCHIVES]: "Archives",
};

const MIME_GROUP_ICONS = {
  [MIME_GROUPS.DOCUMENTS]: "fa-file-lines",
  [MIME_GROUPS.SPREADSHEETS]: "fa-file-excel",
  [MIME_GROUPS.PRESENTATIONS]: "fa-file-powerpoint",
  [MIME_GROUPS.IMAGES]: "fa-file-image",
  [MIME_GROUPS.AUDIO]: "fa-file-audio",
  [MIME_GROUPS.VIDEO]: "fa-file-video",
  [MIME_GROUPS.ARCHIVES]: "fa-file-archive",
};

/**
 * Combined type / MIME-group filter dropdown.
 *
 * Shows "Files" and "Directories" first, then a divider and the MIME groups.
 * Selecting a MIME group implicitly restricts results to files.
 */
export const TypeFilterDropdown = {
  oninit(vnode) {
    vnode.state.isOpen = false;
    vnode.state.onDocumentClick = (event) => {
      if (!event.target.closest('[data-filter-dropdown="Type"]')) {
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
    const { value, onSelect, onClear } = vnode.attrs;
    const { isOpen } = vnode.state;
    const selectedLabel = value ? (TYPE_LABELS[value] || MIME_GROUP_LABELS[value]) : null;
    const selectedIcon = TYPE_ICONS[value] || MIME_GROUP_ICONS[value];

    return m(".position-relative.me-2.mb-2", {
      "data-filter-dropdown": "Type",
    }, [
      m(".btn-group", [
        m("button.btn.btn-outline-secondary.dropdown-toggle.d-flex.align-items-center", {
          type: "button",
          "aria-expanded": String(isOpen),
          style: value ? { borderTopRightRadius: 0, borderBottomRightRadius: 0 } : null,
          onclick: () => {
            vnode.state.isOpen = !isOpen;
          },
        }, [
          selectedIcon && m("i.fa.me-2", { class: selectedIcon }),
          selectedLabel || "Type",
        ]),
        value && m("button.btn.btn-outline-secondary", {
          type: "button",
          "aria-label": "Clear type filter",
          style: { borderTopLeftRadius: 0, borderBottomLeftRadius: 0 },
          onclick: onClear,
        }, m("i.fa.fa-times")),
      ]),
      m("ul.dropdown-menu", {
        class: isOpen ? "show" : "",
        style: { top: "100%", left: 0 },
      }, [
        m("li", m("button.dropdown-item.d-flex.align-items-center", {
          type: "button",
          onclick: () => {
            vnode.state.isOpen = false;
            onSelect(NODE_TYPES.FILE);
          },
        }, [
          m("i.fa.fa-file.me-2"),
          TYPE_LABELS[NODE_TYPES.FILE],
        ])),
        m("li", m("button.dropdown-item.d-flex.align-items-center", {
          type: "button",
          onclick: () => {
            vnode.state.isOpen = false;
            onSelect(NODE_TYPES.DIRECTORY);
          },
        }, [
          m("i.fa.fa-folder.me-2"),
          TYPE_LABELS[NODE_TYPES.DIRECTORY],
        ])),
        m("li", m("hr.dropdown-divider")),
        Object.entries(MIME_GROUP_LABELS).map(([key, optionLabel]) => {
          const iconClass = MIME_GROUP_ICONS[key];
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
