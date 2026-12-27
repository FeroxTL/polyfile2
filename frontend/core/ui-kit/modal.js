import m from "mithril";
import { tinykeys } from "tinykeys";
import { checkAnimationsDisabled, reflow } from "../utils/animations";

/**
 * Optional callback invoked when a modal opens. The dashboard registers queue
 * collapsing here; the core layer must not know about app services.
 */
let onModalOpen = null;

export const setOnModalOpen = (callback) => {
  onModalOpen = callback ?? null;
};

// List of all modals
const modals = new Set();

// Elements focused when each modal opened, restored in order on close.
const focusStack = [];

/** Modals currently rendered, in open order; the last one is top-most. */
const visibleModals = () => Array.from(modals).filter(([, options]) => options.modalShow);

const wantsBackdrop = () => visibleModals().some(([, options]) => options.modalBackdrop);

export const isModalOpen = () => visibleModals().length > 0;

export const getTopModal = () => {
  const visible = visibleModals();
  return visible.length > 0 ? visible[visible.length - 1] : null;
};

// Show component as modal
function showModal(component, options = {}) {
  if (onModalOpen !== null) {
    onModalOpen();
  }
  const modalArgs = [component, options];
  options.modalId = modalArgs;
  options.modalShow = true;
  options.modalBackdrop = component?.backdrop ?? true;
  if (typeof document !== "undefined") {
    focusStack.push(document.activeElement);
  }
  modals.add(modalArgs);
  return modalArgs;
}

function restoreFocus() {
  const previous = focusStack.pop();
  if (
    previous
    && typeof previous.focus === "function"
    && document.contains(previous)
  ) {
    previous.focus({ preventScroll: true });
  }
}

// Fallback for a fade-out that never reports `transitionend`: the CSS
// transition may have finished before the listener was attached (a redraw
// during the fade re-arms the removal hook), so the element would otherwise
// stay in the DOM forever.
const FADE_TIMEOUT_MS = 500;

/**
 * Fade an element out and resolve once it may be detached.
 *
 * The promise is cached on the element: a redraw that tries to remove the
 * same node again joins the original fade instead of arming a second listener
 * that can never fire.
 */
function waitForFadeOut(dom) {
  if (dom._fadeOutPromise) {
    return dom._fadeOutPromise;
  }
  dom.classList.remove("show");
  dom._fadeOutPromise = new Promise((resolve) => {
    let timer = null;
    const controller = new AbortController();
    const finish = () => {
      controller.abort();
      if (timer !== null) {
        clearTimeout(timer);
      }
      resolve();
    };
    const onTransitionEnd = (event) => {
      // Ignore bubbled transitions of nested elements.
      if (event.target === dom) {
        finish();
      }
    };
    dom.addEventListener("transitionend", onTransitionEnd, { signal: controller.signal });
    timer = setTimeout(finish, FADE_TIMEOUT_MS);
  });
  return dom._fadeOutPromise;
}

function removeModal(modalId) {
  if (modals.delete(modalId)) {
    restoreFocus();
    m.redraw();
  }
}

// Close modal with specified modalId
function closeModal(modalId) {
  // Removes modal from visible and starts fade out / close animation
  const [, options] = modalId;
  if (options.modalClosing) {
    // Already closing: repeat calls would otherwise try to delete twice or
    // remove the wrong entry from the registry.
    return;
  }
  options.modalClosing = true;
  if (checkAnimationsDisabled()) {
    modals.delete(modalId);
    restoreFocus();
  } else {
    options.modalShow = false;
  }
}

export const closeTopModal = () => {
  const top = getTopModal();
  if (top !== null) {
    closeModal(top);
  }
};

const isTypingTarget = (target) => (
  Boolean(target)
  && typeof target.closest === "function"
  && Boolean(target.closest("input,textarea,select,button,a,[contenteditable=true]"))
);

/**
 * Focus an autofocus field if the modal declares one, else the dialog shell.
 */
function focusModalContent(dom) {
  const dialog = dom.querySelector(".modal-dialog");
  if (dialog === null) {
    return;
  }
  if (!dialog.hasAttribute("tabindex")) {
    dialog.setAttribute("tabindex", "-1");
  }
  const autofocus = dom.querySelector("[autofocus]");
  (autofocus || dialog).focus({ preventScroll: true });
}

/**
 * Submit the form of the top-most modal via requestSubmit, so browser
 * validation and disabled submit buttons are respected.
 */
function submitTopModalForm() {
  const roots = Array.from(document.querySelectorAll(".modal.d-block"));
  const root = roots.length > 0 ? roots[roots.length - 1] : null;
  if (root === null) {
    return;
  }
  const form = root.querySelector("form");
  if (form === null) {
    return;
  }
  const submit = Array.from(
    form.querySelectorAll("button[type=submit],input[type=submit]"),
  ).find((element) => !element.disabled);
  if (!submit) {
    return;
  }
  form.requestSubmit(submit);
}

// Keybindings for every open modal. The default tinykeys ignore is not used:
// Escape must close even while focus is inside an input, and Enter inside a
// Form control is left to the browser's native form submission.
const modalKeybindings = {
  Escape: (event) => {
    if (!isModalOpen()) {
      return;
    }
    event.preventDefault();
    closeTopModal();
    m.redraw();
  },
  Enter: (event) => {
    if (!isModalOpen() || isTypingTarget(event.target)) {
      return;
    }
    event.preventDefault();
    submitTopModalForm();
  },
};

const modalKeybindingIgnore = (event) => event.repeat || Boolean(event.isComposing);


// Modal and its backdrop
const ModalsAndBackdrop = {
  oncreate(vnode) {
    vnode.state.unsubscribeShortcuts = tinykeys(window, modalKeybindings, {
      ignore: modalKeybindingIgnore,
    });
  },

  onremove(vnode) {
    if (vnode.state.unsubscribeShortcuts) {
      vnode.state.unsubscribeShortcuts();
    }
  },

  view() {
    return [
      // Render modals
      Array.from(modals).map(([component, options]) => m(component, options)),

      // Render backdrop
      wantsBackdrop() && m(".modal-backdrop fade", {
        oncreate: (vnode) => {
          // Trigger a reflow to ensure the initial state is painted
          reflow(vnode.dom);
          // Start fade in animation
          vnode.dom.classList.add("show");
        },

        onbeforeremove: (vnode) => (
          // If animations are disabled hide immediately, else fade out and
          // detach once the fade is over (or the timeout fired).
          !checkAnimationsDisabled() && waitForFadeOut(vnode.dom)
        ),
      })
    ]
  }
};


const Modal = {
  modalCloseButton: {
    view(vnode) {
      return (
        m("button.btn-close[aria-label=Close]", {
          onclick: (e) => { e.preventDefault(); closeModal(vnode.attrs.modalId)},
        })
      )
    }
  },

  modalHeader: {
    view(vnode) {
      return (
        m(".modal-header", [
          m("h5", vnode.attrs.title),
          m(Modal.modalCloseButton, vnode.attrs),
        ])
      )
    },
  },

  view(vnode) {
    return vnode.attrs.modalShow && m(
      ".modal app-ignore-selection d-block", {
        class: vnode.attrs.fade === false ? "show" : "fade",
        onclick: (e) => {
          if (!e.target.closest('.modal-dialog')) {
            // Click on backdrop, close modal
            closeModal(vnode.attrs.modalId);
          }
        },
        oncreate: (v) => {
          // Trigger a reflow to ensure the initial state is painted
          reflow(v.dom);
          // Start fade in animation
          v.dom.classList.add("show");
          focusModalContent(v.dom);
        },
        onbeforeremove: (v) => {
          // If fading is disabled by settings or animations disabled by user
          if (!v.dom.classList.contains("fade") || checkAnimationsDisabled()) {return null}

          // Fade out, then drop the modal from the registry (onremove also
          // does it, the fade may end after Mithril detached the node).
          return waitForFadeOut(v.dom).then(() => {
            removeModal(vnode.attrs.modalId);
          });
        },
        onremove() {
          // Modal can be already removed by "transitionend" event.
          // Guard against removing the wrong modal when Mithril recreates a
          // surviving modal in a different array position while the previous
          // one is fading out (the stale instance must not delete the live one).
          // Read the live options from the modalId tuple: a component that
          // copies its attrs (e.g. ImageViewerModal adds `fade: false`) passes
          // a stale snapshot of modalShow into vnode.attrs.
          const [, options] = vnode.attrs.modalId;
          if (options.modalShow === false) {
            removeModal(vnode.attrs.modalId);
          }
        },
      },
      vnode.children,
    );
  }
};

export { Modal, ModalsAndBackdrop, showModal, closeModal };
