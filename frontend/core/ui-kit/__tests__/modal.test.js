// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import {
  Modal,
  ModalsAndBackdrop,
  closeModal,
  closeTopModal,
  getTopModal,
  isModalOpen,
  setOnModalOpen,
  showModal,
} from "../modal";

const TestModal = {
  view(vnode) {
    return m(Modal, vnode.attrs,
      m(".modal-dialog", m(".modal-content", [
        m(Modal.modalHeader, { title: "Test" }),
        m("form", { onsubmit: (event) => { event.preventDefault(); vnode.attrs.onSubmit(); } }, [
          m(".modal-body", m("input[name=q]")),
          m(".modal-footer", [
            m("button[type=button]", "Cancel"),
            vnode.attrs.disableSubmit
              ? m("button[type=submit][disabled]", "OK")
              : m("button[type=submit]", "OK"),
          ]),
        ]),
      ])));
  },
};

describe("showModal() open hook", () => {
  afterEach(() => setOnModalOpen());

  it("calls the registered callback when a modal opens", () => {
    const onOpen = vi.fn();
    setOnModalOpen(onOpen);

    showModal(TestModal);

    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

let root = null;

const renderModals = () => {
  m.render(root, m(ModalsAndBackdrop));
};

const pressKey = (target, init) => {
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
};

beforeEach(() => {
  // Animations disabled: closing deletes the modal synchronously.
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  root = document.createElement("div");
  document.body.appendChild(root);
  renderModals();
});

afterEach(() => {
  while (isModalOpen()) {
    closeTopModal();
  }
  m.render(root, null);
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("modal registry", () => {
  it("reports open state and the top-most modal", () => {
    expect(isModalOpen()).toBe(false);

    const first = showModal(TestModal, { onSubmit: vi.fn() });
    const second = showModal(TestModal, { onSubmit: vi.fn() });
    renderModals();

    expect(isModalOpen()).toBe(true);
    expect(getTopModal()).toBe(second);

    closeModal(second);
    expect(getTopModal()).toBe(first);
  });

  it("closeTopModal closes the newest modal only", () => {
    showModal(TestModal, { onSubmit: vi.fn() });
    showModal(TestModal, { onSubmit: vi.fn() });
    renderModals();

    closeTopModal();
    renderModals();

    expect(isModalOpen()).toBe(true);
    closeTopModal();
    expect(isModalOpen()).toBe(false);
  });

  it("ignores repeated close calls", () => {
    const modalId = showModal(TestModal, { onSubmit: vi.fn() });
    renderModals();

    closeModal(modalId);
    closeModal(modalId);

    expect(isModalOpen()).toBe(false);
    expect(() => renderModals()).not.toThrow();

    const another = showModal(TestModal, { onSubmit: vi.fn() });
    renderModals();
    expect(isModalOpen()).toBe(true);
    closeModal(another);
    renderModals();
    expect(isModalOpen()).toBe(false);
  });
});

describe("modal keybindings", () => {
  it("Escape closes the top-most modal only", () => {
    const first = showModal(TestModal, { onSubmit: vi.fn() });
    showModal(TestModal, { onSubmit: vi.fn() });
    renderModals();

    pressKey(window, { key: "Escape", code: "Escape" });
    renderModals();

    expect(isModalOpen()).toBe(true);
    expect(getTopModal()).toBe(first);

    pressKey(window, { key: "Escape", code: "Escape" });
    renderModals();

    expect(isModalOpen()).toBe(false);
  });

  it("Escape closes the modal while typing in an input", () => {
    showModal(TestModal, { onSubmit: vi.fn() });
    renderModals();
    const input = root.querySelector("input[name=q]");
    input.focus();

    pressKey(input, { key: "Escape", code: "Escape" });
    renderModals();

    expect(isModalOpen()).toBe(false);
  });

  it("Enter submits the modal form when focus is on the dialog", () => {
    const onSubmit = vi.fn();
    showModal(TestModal, { onSubmit });
    renderModals();

    // The oncreate hook focuses the dialog shell.
    expect(root.querySelector(".modal-dialog").contains(document.activeElement)).toBe(true);

    pressKey(window, { key: "Enter", code: "Enter" });
    renderModals();

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("Enter does not submit when the submit button is disabled", () => {
    const onSubmit = vi.fn();
    showModal(TestModal, { onSubmit, disableSubmit: true });
    renderModals();

    pressKey(window, { key: "Enter", code: "Enter" });
    renderModals();

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("Enter inside an input is left to the browser's native form handling", () => {
    const onSubmit = vi.fn();
    showModal(TestModal, { onSubmit });
    renderModals();
    const input = root.querySelector("input[name=q]");
    input.focus();

    pressKey(input, { key: "Enter", code: "Enter" });
    renderModals();

    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("modal removal with animations", () => {
  beforeEach(() => {
    // Animations enabled: closing fades out before the node is detached.
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
  });

  const flush = () => new Promise((resolve) => { setTimeout(resolve, 0); });

  it("runs onremove when the component copies its attrs (e.g. adds fade: false)", () => {
    // ImageViewerModal renders m(Modal, {fade: false, ...attrs}): the copied
    // attrs snapshot keeps modalShow=true, so the live options must be read.
    const onremove = vi.fn();
    const CopiedAttrsModal = {
      onremove,
      view(vnode) {
        return m(Modal, { fade: false, ...vnode.attrs },
          m(".modal-dialog", m(".modal-content", [
            m(".modal-header", m(Modal.modalCloseButton, vnode.attrs)),
            m(".modal-body", "copied"),
          ])));
      },
    };

    const modalId = showModal(CopiedAttrsModal, {});
    renderModals();
    closeModal(modalId);
    renderModals();
    renderModals();

    expect(onremove).toHaveBeenCalledTimes(1);
    expect(root.querySelector(".modal")).toBe(null);
  });

  it("removes the dialog and the backdrop once the fade ends", async () => {
    const modalId = showModal(TestModal, { onSubmit: vi.fn() });
    renderModals();
    closeModal(modalId);
    renderModals();

    // A redraw while the fade is running must not arm a second listener.
    renderModals();
    const dialog = root.querySelector(".modal");
    const backdrop = root.querySelector(".modal-backdrop");
    expect(dialog).not.toBe(null);
    expect(backdrop).not.toBe(null);

    dialog.dispatchEvent(new TransitionEvent("transitionend", { bubbles: true }));
    backdrop.dispatchEvent(new TransitionEvent("transitionend", { bubbles: true }));
    await flush();
    renderModals();
    await flush();

    expect(root.querySelector(".modal-backdrop")).toBe(null);
    expect(root.querySelector(".modal")).toBe(null);
    expect(isModalOpen()).toBe(false);
  });

    it("keeps the backdrop when one modal closes and leaves a second one open", async () => {
    vi.useFakeTimers();
    try {
      const SecondModal = {
        view(vnode) {
          return m(Modal, vnode.attrs, m(".modal-dialog", m(".modal-content", [
            m(".modal-body", "second"),
          ])));
        },
      };

      const first = showModal(TestModal, { onSubmit: vi.fn() });
      renderModals();
      // A picker is replaced by another modal in the same event: the first one
      // is still fading out while the second is already rendered.
      closeModal(first);
      showModal(SecondModal, {});
      renderModals();

      // Let the outgoing modal's fade-out fallback timer fire (no real
      // transitions in jsdom) and settle Mithril's removal callbacks.
      vi.advanceTimersByTime(600);
      await Promise.resolve();
      vi.advanceTimersByTime(50);
      await Promise.resolve();
      renderModals();
      await Promise.resolve();
      renderModals();

      // The surviving modal must still be open, with a backdrop behind it.
      expect(isModalOpen()).toBe(true);
      expect(root.querySelector(".modal-backdrop")).not.toBe(null);
      expect(root.querySelector(".modal-dialog").textContent).toBe("second");

      closeTopModal();
      renderModals();
      vi.advanceTimersByTime(600);
      await Promise.resolve();
      vi.advanceTimersByTime(50);
      await Promise.resolve();
      renderModals();

      expect(isModalOpen()).toBe(false);
      expect(root.querySelector(".modal-backdrop")).toBe(null);
      expect(root.querySelector(".modal")).toBe(null);
    } finally {
      vi.useRealTimers();
    }
  });

  it("removes the backdrop even when no transitionend ever fires", async () => {
    vi.useFakeTimers();
    try {
      const modalId = showModal(TestModal, { onSubmit: vi.fn() });
      renderModals();
      closeModal(modalId);
      renderModals();
      expect(root.querySelector(".modal-backdrop")).not.toBe(null);

      // The transition may have finished before the listener was attached.
      const fadeTimeoutMs = 1000;
      vi.advanceTimersByTime(fadeTimeoutMs);
      await Promise.resolve();
      renderModals();
      await Promise.resolve();

      expect(root.querySelector(".modal-backdrop")).toBe(null);
      expect(isModalOpen()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("modal focus management", () => {
  it("restores focus to the previously focused element on close", () => {
    const button = document.createElement("button");
    document.body.appendChild(button);
    button.focus();
    expect(document.activeElement).toBe(button);

    const modalId = showModal(TestModal, { onSubmit: vi.fn() });
    renderModals();
    expect(document.activeElement).not.toBe(button);

    closeModal(modalId);
    renderModals();

    expect(document.activeElement).toBe(button);
  });

  it("focuses an autofocus field instead of the dialog shell", () => {
    const WithAutofocus = {
      view(vnode) {
        return m(Modal, vnode.attrs,
          m(".modal-dialog", m(".modal-content", [
            m(".modal-body", m("input[autofocus][name=auto]")),
          ])));
      },
    };
    showModal(WithAutofocus, {});
    renderModals();

    expect(document.activeElement).toBe(root.querySelector("input[name=auto]"));
  });
});
