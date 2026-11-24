// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { ModifiedFilterDropdown } from "../ModifiedFilterDropdown";
import { MODIFIED_PRESETS } from "../../../constants/search";

let root = null;

const render = (component, attrs = {}) => {
  root = document.createElement("div");
  document.body.appendChild(root);
  m.mount(root, { view: () => m(component, attrs) });
  return root;
};

const click = (element) => {
  element.click();
  m.redraw.sync();
};

describe("ModifiedFilterDropdown rendering", () => {
  beforeEach(() => {
    root = null;
  });

  afterEach(() => {
    root?.remove();
    vi.restoreAllMocks();
  });

  it("renders the modified label by default", () => {
    const element = render(ModifiedFilterDropdown, {
      value: null,
      onSelect: vi.fn(),
      onCustomSelect: vi.fn(),
    });

    expect(element.querySelector("button").textContent).toBe("Modified");
  });

  it("renders the selected preset label", () => {
    const element = render(ModifiedFilterDropdown, {
      value: MODIFIED_PRESETS.TODAY,
      onSelect: vi.fn(),
      onCustomSelect: vi.fn(),
    });

    expect(element.querySelector("button").textContent).toBe("Today");
  });

  it("shows preset options on open", () => {
    const element = render(ModifiedFilterDropdown, {
      value: null,
      onSelect: vi.fn(),
      onCustomSelect: vi.fn(),
    });

    click(element.querySelector("button"));

    const items = element.querySelectorAll(".dropdown-item");
    expect(items.length).toBe(Object.keys(MODIFIED_PRESETS).length);
  });
});

describe("ModifiedFilterDropdown interaction", () => {
  beforeEach(() => {
    root = null;
  });

  afterEach(() => {
    root?.remove();
    vi.restoreAllMocks();
  });

  it("switches to the custom range form when custom range is clicked", () => {
    const element = render(ModifiedFilterDropdown, {
      value: null,
      onSelect: vi.fn(),
      onCustomSelect: vi.fn(),
    });

    click(element.querySelector("button"));
    const customItem = [...element.querySelectorAll(".dropdown-item")]
      .find((item) => item.textContent.includes("Custom range"));
    click(customItem);

    expect(element.querySelector("input[type='date']#modified-after")).not.toBeNull();
    expect(element.querySelector("input[type='date']#modified-before")).not.toBeNull();
  });

  it("returns to presets when cancel is clicked", () => {
    const element = render(ModifiedFilterDropdown, {
      value: null,
      onSelect: vi.fn(),
      onCustomSelect: vi.fn(),
    });

    click(element.querySelector("button"));
    const customItem = [...element.querySelectorAll(".dropdown-item")]
      .find((item) => item.textContent.includes("Custom range"));
    click(customItem);

    const cancelButton = [...element.querySelectorAll("button")]
      .find((button) => button.textContent === "Cancel");
    click(cancelButton);

    expect(element.querySelector("input[type='date']")).toBeNull();
  });

  it("applies the custom range and closes the menu", () => {
    const onCustomSelect = vi.fn();
    const element = render(ModifiedFilterDropdown, {
      value: null,
      onSelect: vi.fn(),
      onCustomSelect,
    });

    click(element.querySelector("button"));
    const customItem = [...element.querySelectorAll(".dropdown-item")]
      .find((item) => item.textContent.includes("Custom range"));
    click(customItem);

    const afterInput = element.querySelector("#modified-after");
    const beforeInput = element.querySelector("#modified-before");
    afterInput.value = "2026-01-01";
    afterInput.dispatchEvent(new Event("input", { bubbles: true }));
    beforeInput.value = "2026-01-31";
    beforeInput.dispatchEvent(new Event("input", { bubbles: true }));
    m.redraw.sync();

    const applyButton = [...element.querySelectorAll("button")]
      .find((button) => button.textContent === "Apply");
    click(applyButton);

    expect(onCustomSelect).toHaveBeenCalledWith("2026-01-01", "2026-01-31");
    expect(element.querySelector(".dropdown-menu.show")).toBeNull();
  });

  it("calls onClear when the clear button is clicked", () => {
    const onClear = vi.fn();
    const element = render(ModifiedFilterDropdown, {
      value: MODIFIED_PRESETS.TODAY,
      onSelect: vi.fn(),
      onCustomSelect: vi.fn(),
      onClear,
    });

    click(element.querySelector("button[aria-label='Clear modified filter']"));

    expect(onClear).toHaveBeenCalled();
  });
});
