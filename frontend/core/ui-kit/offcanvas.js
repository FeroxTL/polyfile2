import m from "mithril";
import { tinykeys } from "tinykeys";
import { checkAnimationsDisabled, reflow } from "../utils/animations";
import { isModalOpen } from "./modal";

const keybindingIgnore = (event) => event.repeat || Boolean(event.isComposing);

const focusPanel = (vnode) => {
  vnode.state.previousFocus = document.activeElement;
  vnode.state.panel?.focus({ preventScroll: true });
};

const restoreFocus = (vnode) => {
  const previous = vnode.state.previousFocus;
  vnode.state.previousFocus = null;
  if (
    previous
    && typeof previous.focus === "function"
    && document.contains(previous)
  ) {
    previous.focus({ preventScroll: true });
  }
};

/**
 * Bootstrap offcanvas drawer, controlled by the parent through `open`/`onclose`.
 * CSS comes from Bootstrap; behaviour (focus, Escape, backdrop) is Mithril.
 */
export const Offcanvas = {
  oninit(vnode) {
    vnode.state.open = Boolean(vnode.attrs.open);
    vnode.state.wasOpen = vnode.state.open;
    vnode.state.previousFocus = null;
    vnode.state.panel = null;
  },

  oncreate(vnode) {
    vnode.state.unsubscribeShortcuts = tinykeys(window, {
      Escape: (event) => {
        if (!vnode.state.open || isModalOpen()) {
          return;
        }
        event.preventDefault();
        vnode.attrs.onclose?.();
      },
    }, { ignore: keybindingIgnore });
  },

  onupdate(vnode) {
    const open = Boolean(vnode.attrs.open);
    if (open === vnode.state.wasOpen) {
      return;
    }
    vnode.state.wasOpen = open;
    if (open) {
      focusPanel(vnode);
    } else {
      restoreFocus(vnode);
    }
  },

  onremove(vnode) {
    vnode.state.unsubscribeShortcuts?.();
  },

  view(vnode) {
    const { attrs } = vnode;
    const open = Boolean(attrs.open);
    // The Escape handler closes over the first vnode, so keep the flag on state.
    vnode.state.open = open;
    const titleId = `${attrs.id}-title`;
    const placement = attrs.placement === "end" ? "offcanvas-end" : "offcanvas-start";
    const classes = ["offcanvas", placement, open ? "show" : "", attrs.class]
      .filter(Boolean)
      .join(" ");
    const close = () => attrs.onclose?.();

    return [
      open && m(".offcanvas-backdrop.fade", {
        onclick: close,
        oncreate: (v) => {
          if (!checkAnimationsDisabled()) {
            reflow(v.dom);
          }
          v.dom.classList.add("show");
        },
      }),
      m(".offcanvas", {
        id: attrs.id,
        class: classes,
        tabindex: "-1",
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": titleId,
        oncreate: (v) => {
          vnode.state.panel = v.dom;
          if (vnode.state.open) {
            focusPanel(vnode);
          }
        },
      }, [
        m(".offcanvas-header", [
          m("h5.offcanvas-title", { id: titleId }, attrs.title),
          m("button.btn-close[type=button][aria-label=Close]", { onclick: close }),
        ]),
        m(".offcanvas-body", vnode.children),
      ]),
    ];
  },
};
