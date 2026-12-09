// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import m from "mithril";
import { Spinner } from "../spinner";

const renderSpinner = (attrs) => {
  const root = document.createElement("div");
  m.render(root, m(Spinner, attrs));
  return root.querySelector(".spinner-border");
};

describe("Spinner", () => {
  it("renders the default Bootstrap spinner without an inline size", () => {
    const dom = renderSpinner({});

    expect(dom).not.toBeNull();
    expect(dom.getAttribute("role")).toBe("status");
    expect(dom.querySelector(".visually-hidden").textContent).toBe("Loading");
    expect(dom.style.height).toBe("");
  });

  it("merges an extra class with spinner-border", () => {
    const dom = renderSpinner({ class: "spinner-border-sm" });

    expect(dom.classList.contains("spinner-border")).toBe(true);
    expect(dom.classList.contains("spinner-border-sm")).toBe(true);
  });

  it("applies an explicit inline size when given", () => {
    const dom = renderSpinner({ size: "24px" });

    expect(dom.style.height).toBe("24px");
    expect(dom.style.width).toBe("24px");
  });
});
