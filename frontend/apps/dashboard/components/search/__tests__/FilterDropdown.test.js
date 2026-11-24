// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { FilterDropdown } from "../FilterDropdown";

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

const clickOutside = () => {
  document.body.dispatchEvent(new Event("click", { bubbles: true }));
  m.redraw.sync();
};

describe("FilterDropdown rendering", () => {
  beforeEach(() => {
    root = null;
  });

  afterEach(() => {
    root?.remove();
    vi.restoreAllMocks();
  });

  it("renders the label when no value is selected", () => {
    const element = render(FilterDropdown, {
      label: "Sort",
      value: null,
      options: { name_asc: "Name" },
      onSelect: vi.fn(),
    });

    expect(element.querySelector("button").textContent).toBe("Sort");
  });

  it("renders the selected option label", () => {
    const element = render(FilterDropdown, {
      label: "Sort",
      value: "name_asc",
      options: { name_asc: "Name: A → Z" },
      onSelect: vi.fn(),
    });

    expect(element.querySelector("button").textContent).toBe("Name: A → Z");
  });
});

describe("FilterDropdown interaction", () => {
  beforeEach(() => {
    root = null;
  });

  afterEach(() => {
    root?.remove();
    vi.restoreAllMocks();
  });

  it("shows the menu after clicking the toggle", () => {
    const element = render(FilterDropdown, {
      label: "Sort",
      value: null,
      options: { name_asc: "Name" },
      onSelect: vi.fn(),
    });

    click(element.querySelector("button"));

    expect(element.querySelector(".dropdown-menu.show")).not.toBeNull();
  });

  it("closes the menu when clicking outside", () => {
    const element = render(FilterDropdown, {
      label: "Sort",
      value: null,
      options: { name_asc: "Name" },
      onSelect: vi.fn(),
    });

    click(element.querySelector("button"));
    clickOutside();

    expect(element.querySelector(".dropdown-menu.show")).toBeNull();
  });

  it("calls onSelect and closes the menu when an option is clicked", () => {
    const onSelect = vi.fn();
    const element = render(FilterDropdown, {
      label: "Sort",
      value: null,
      options: { name_asc: "Name" },
      onSelect,
    });

    click(element.querySelector("button"));
    click(element.querySelector(".dropdown-item"));

    expect(onSelect).toHaveBeenCalledWith("name_asc");
    expect(element.querySelector(".dropdown-menu.show")).toBeNull();
  });

  it("shows a clear button when a value and onClear are provided", () => {
    const onClear = vi.fn();
    const element = render(FilterDropdown, {
      label: "Sort",
      value: "name_asc",
      options: { name_asc: "Name" },
      onSelect: vi.fn(),
      onClear,
    });

    const clearButton = element.querySelector("button[aria-label='Clear Sort']");
    expect(clearButton).not.toBeNull();

    click(clearButton);
    expect(onClear).toHaveBeenCalled();
  });

  it("does not show a clear button when onClear is omitted", () => {
    const element = render(FilterDropdown, {
      label: "Sort",
      value: "name_asc",
      options: { name_asc: "Name" },
      onSelect: vi.fn(),
    });

    expect(element.querySelector("button[aria-label='Clear Sort']")).toBeNull();
  });

  it("renders icons when provided", () => {
    const element = render(FilterDropdown, {
      label: "Type",
      value: null,
      options: { file: "File" },
      icons: { file: "fa-file" },
      onSelect: vi.fn(),
    });

    click(element.querySelector("button"));

    expect(element.querySelector(".dropdown-item .fa-file")).not.toBeNull();
  });
});
