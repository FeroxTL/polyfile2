// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { TypeFilterDropdown } from "../TypeFilterDropdown";
import { MIME_GROUPS, NODE_TYPES } from "../../../constants/search";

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

describe("TypeFilterDropdown", () => {
  beforeEach(() => {
    root = null;
  });

  afterEach(() => {
    root?.remove();
    vi.restoreAllMocks();
  });

  it("renders the type label by default", () => {
    const element = render(TypeFilterDropdown, {
      value: null,
      onSelect: vi.fn(),
    });

    expect(element.querySelector("button").textContent.trim()).toBe("Type");
  });

  it("renders the selected type label", () => {
    const element = render(TypeFilterDropdown, {
      value: NODE_TYPES.FILE,
      onSelect: vi.fn(),
    });

    expect(element.querySelector("button").textContent.trim()).toBe("Files");
  });

  it("renders the selected MIME group label", () => {
    const element = render(TypeFilterDropdown, {
      value: MIME_GROUPS.IMAGES,
      onSelect: vi.fn(),
    });

    expect(element.querySelector("button").textContent.trim()).toBe("Images");
  });

  it("lists files, directories and MIME groups", () => {
    const element = render(TypeFilterDropdown, {
      value: null,
      onSelect: vi.fn(),
    });

    click(element.querySelector("button"));
    const items = element.querySelectorAll(".dropdown-item");

    expect(items.length).toBe(2 + Object.keys(MIME_GROUPS).length);
    expect(items[0].textContent).toBe("Files");
    expect(items[1].textContent).toBe("Directories");
  });

  it("calls onSelect with the node type for files", () => {
    const onSelect = vi.fn();
    const element = render(TypeFilterDropdown, {
      value: null,
      onSelect,
    });

    click(element.querySelector("button"));
    click(element.querySelectorAll(".dropdown-item")[0]);

    expect(onSelect).toHaveBeenCalledWith(NODE_TYPES.FILE);
  });

  it("calls onSelect with the MIME group key", () => {
    const onSelect = vi.fn();
    const element = render(TypeFilterDropdown, {
      value: null,
      onSelect,
    });

    click(element.querySelector("button"));
    const items = element.querySelectorAll(".dropdown-item");
    click(items[items.length - 1]);

    expect(onSelect).toHaveBeenCalledWith(expect.stringMatching(/^[a-z_]+$/u));
  });

  it("calls onClear when the clear button is clicked", () => {
    const onClear = vi.fn();
    const element = render(TypeFilterDropdown, {
      value: NODE_TYPES.FILE,
      onSelect: vi.fn(),
      onClear,
    });

    click(element.querySelector("button[aria-label='Clear type filter']"));

    expect(onClear).toHaveBeenCalled();
  });
});
