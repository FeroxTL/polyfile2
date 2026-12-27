// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { Offcanvas } from "../offcanvas";
import { closeTopModal, isModalOpen, showModal } from "../modal";

const DummyModal = {
  view: () => m(".modal-dialog", "Modal"),
};

let root = null;
let onclose = null;

const attrs = (overrides = {}) => ({
  id: "test-offcanvas",
  title: "Menu",
  open: false,
  onclose,
  ...overrides,
});

const render = (overrides = {}) => {
  m.render(root, m(Offcanvas, attrs(overrides), m("p.body-child", "Body")));
};

const renderWithPreviousFocus = (open) => {
  m.render(root, [
    m("button#previous", "Previous"),
    m(Offcanvas, attrs({ open }), m("p.body-child", "Body")),
  ]);
};

const pressKey = (target, init) => {
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
};

beforeEach(() => {
  // Animations disabled: backdrop show is applied synchronously.
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  onclose = vi.fn();
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  while (isModalOpen()) {
    closeTopModal();
  }
  m.render(root, null);
  root.remove();
  root = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Offcanvas rendering", () => {
  it("renders a closed drawer with header, close button and body", () => {
    render();
    const panel = root.querySelector(".offcanvas");

    expect(panel).not.toBeNull();
    expect(panel.classList.contains("offcanvas-start")).toBe(true);
    expect(panel.classList.contains("show")).toBe(false);
    expect(panel.querySelector(".offcanvas-header .offcanvas-title").textContent).toBe("Menu");
    expect(panel.querySelector(".offcanvas-header .btn-close")).not.toBeNull();
    expect(panel.querySelector(".offcanvas-body .body-child").textContent).toBe("Body");
    expect(root.querySelector(".offcanvas-backdrop")).toBeNull();
  });

  it("shows the drawer and backdrop when open", () => {
    render({ open: true });
    const panel = root.querySelector(".offcanvas");

    expect(panel.classList.contains("show")).toBe(true);
    expect(root.querySelector(".offcanvas-backdrop")).not.toBeNull();
  });

  it("supports the end placement", () => {
    render({ open: true, placement: "end" });
    expect(root.querySelector(".offcanvas").classList.contains("offcanvas-end")).toBe(true);
  });

  it("wires dialog accessibility attributes to the title", () => {
    render({ open: true });
    const panel = root.querySelector(".offcanvas");
    const title = panel.querySelector(".offcanvas-title");

    expect(panel.getAttribute("tabindex")).toBe("-1");
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(panel.getAttribute("aria-modal")).toBe("true");
    expect(panel.getAttribute("aria-labelledby")).toBe(title.id);
    expect(title.id).toBe("test-offcanvas-title");
  });
});

describe("Offcanvas closing", () => {
  it("calls onclose when the close button is clicked", () => {
    render({ open: true });

    root.querySelector(".btn-close").click();

    expect(onclose).toHaveBeenCalledTimes(1);
  });

  it("calls onclose when the backdrop is clicked", () => {
    render({ open: true });

    root.querySelector(".offcanvas-backdrop").click();

    expect(onclose).toHaveBeenCalledTimes(1);
  });

  it("calls onclose on Escape while open", () => {
    render({ open: true });

    pressKey(window, { key: "Escape", code: "Escape" });

    expect(onclose).toHaveBeenCalledTimes(1);
  });

  it("ignores Escape while closed", () => {
    render();

    pressKey(window, { key: "Escape", code: "Escape" });

    expect(onclose).not.toHaveBeenCalled();
  });

  it("ignores Escape while a modal is open", () => {
    showModal(DummyModal);
    render({ open: true });

    pressKey(window, { key: "Escape", code: "Escape" });

    expect(onclose).not.toHaveBeenCalled();
  });

  it("unsubscribes from Escape on removal", () => {
    render({ open: true });
    m.render(root, null);

    pressKey(window, { key: "Escape", code: "Escape" });

    expect(onclose).not.toHaveBeenCalled();
  });
});

describe("Offcanvas focus management", () => {
  it("focuses the panel on open and restores focus on close", () => {
    renderWithPreviousFocus(false);
    const previous = root.querySelector("#previous");
    previous.focus();

    renderWithPreviousFocus(true);
    expect(document.activeElement).toBe(root.querySelector(".offcanvas"));

    renderWithPreviousFocus(false);
    expect(document.activeElement).toBe(previous);
  });

  it("focuses the panel when initially rendered open", () => {
    renderWithPreviousFocus(true);
    expect(document.activeElement).toBe(root.querySelector(".offcanvas"));
  });
});
