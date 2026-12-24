// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { DashboardActionMoreMenu } from "../DashboardActionMoreMenu";

let root = null;

const render = (attrs = {}) => {
  root = document.createElement("div");
  document.body.appendChild(root);
  m.mount(root, { view: () => m(DashboardActionMoreMenu, attrs) });
  return root;
};

const click = (element) => {
  element.click();
  m.redraw.sync();
};

const RENAME = { icon: "fa-edit", title: "Rename" };
const COPY = { icon: "fa-copy", title: "Copy to" };

describe("DashboardActionMoreMenu", () => {
  beforeEach(() => {
    root = null;
  });

  afterEach(() => {
    root?.remove();
    vi.restoreAllMocks();
  });

  it("renders the trigger and hides the menu by default", () => {
    const element = render({ items: [RENAME, COPY] });

    // The wrapper is a btn-group: it nests into the mobile bar's button group
    // and anchors the dropdown menu. The trigger is a dropdown-toggle so
    // Bootstrap does not square its corners (the menu <ul> is its last
    // sibling, which would otherwise match the group's squaring rule).
    expect(element.firstElementChild.className).toContain("btn-group");
    const trigger = element.querySelector("button.btn");
    expect(trigger.className).toContain("dropdown-toggle");
    expect(trigger.title).toBe("More actions");
    expect(element.querySelector("ul.dropdown-menu").className).not.toContain("show");
  });

  it("opens the menu on trigger click", () => {
    const element = render({ items: [RENAME, COPY] });

    click(element.querySelector("button.btn"));

    const menu = element.querySelector("ul.dropdown-menu");
    expect(menu.className).toContain("show");
    expect(element.querySelectorAll(".dropdown-item").length).toBe(2);
  });

  it("runs the item handler and closes the menu on item click", () => {
    const onRename = vi.fn();
    const element = render({ items: [{ ...RENAME, onClick: onRename }] });

    click(element.querySelector("button.btn"));
    click(element.querySelectorAll(".dropdown-item")[0]);

    expect(onRename).toHaveBeenCalledOnce();
    expect(element.querySelector("ul.dropdown-menu").className).not.toContain("show");
  });

  it("does not run the handler of a disabled item", () => {
    const onClick = vi.fn();
    const element = render({
      items: [{ ...RENAME, disabled: true, onClick }],
    });

    click(element.querySelector("button.btn"));
    element.querySelectorAll(".dropdown-item")[0].click();

    expect(onClick).not.toHaveBeenCalled();
  });

  it("closes the menu on an outside click", () => {
    const element = render({ items: [RENAME, COPY] });

    click(element.querySelector("button.btn"));
    expect(element.querySelector("ul.dropdown-menu").className).toContain("show");

    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    m.redraw.sync();

    expect(element.querySelector("ul.dropdown-menu").className).not.toContain("show");
  });
});