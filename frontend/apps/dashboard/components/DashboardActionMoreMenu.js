import m from "mithril";

/**
 * "More actions" dropdown for the selection action bar.
 *
 * Bootstrap's dropdown JS is not used in this project; menu visibility is
 * driven by component state and a document click listener closes it (the same
 * pattern as the search FilterDropdown).
 */
export const DashboardActionMoreMenu = {
  oninit(vnode) {
    vnode.state.isOpen = false;
    vnode.state.onDocumentClick = (event) => {
      if (!event.target.closest("[data-action-more-menu]")) {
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
    const { items } = vnode.attrs;
    const { isOpen } = vnode.state;

    // A btn-group wrapper: it nests into the mobile bar's button group (Bootstrap
    // overlaps it and squares its edges) and, being position: relative itself,
    // anchors the dropdown; in the spaced bar it looks like a plain button.
    return m(".btn-group", { "data-action-more-menu": "" }, [
      // The dropdown <ul> makes this button "not last child", which Bootstrap
      // would square its right corners of; dropdown-toggle opts it out (its
      // caret duplicates the ellipsis icon and is hidden in fsnode-list.scss).
      m("button.btn.btn-outline-light.dropdown-toggle", {
        type: "button",
        "aria-expanded": String(isOpen),
        title: "More actions",
        onclick: () => {
          vnode.state.isOpen = !isOpen;
        },
      }, m("span.fa.fa-ellipsis-v[aria-hidden=true]")),
      m("ul.dropdown-menu", {
        class: isOpen ? "show" : "",
        style: { top: "100%", right: 0 },
      }, items.map((item) => m("li", m("button.dropdown-item.d-flex.align-items-center", {
        type: "button",
        disabled: item.disabled,
        // A disabled item must not run its handler even if the click reaches it.
        onclick: item.disabled ? null : () => {
          vnode.state.isOpen = false;
          item.onClick();
        },
      }, [
        m("span.fa.me-2[aria-hidden=true]", { class: item.icon }),
        item.title,
      ])))),
    ]);
  },
};