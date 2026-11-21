// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import FsNodeItemView from "../FsNodeItemView";

const makeFsNode = (id = "1", overrides = {}) => ({
  id,
  name: `${id}.txt`,
  type: "file",
  selected: false,
  ...overrides,
});

const renderItem = (fsnodeList, fsNode) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  m.render(root, m(FsNodeItemView, { fsnodeList, fsNode }));
  return root.querySelector("li");
};

const renderItems = (fsnodeList, fsNodes) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  m.render(root, fsNodes.map((fsNode) => m(FsNodeItemView, { fsnodeList, fsNode })));
  return Array.from(root.querySelectorAll("li"));
};

const click = (element, init = {}) => {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
};

afterEach(() => {
  document.body.innerHTML = "";
});

describe("FsNodeItemView", () => {
  it("reports row semantics for assistive technology", () => {
    const li = renderItem({ selectFsNode: vi.fn() }, makeFsNode("1", { selected: true }));

    expect(li.getAttribute("role")).toBe("option");
    expect(li.getAttribute("aria-selected")).toBe("true");
  });

  it("passes no modifiers for a plain click", () => {
    const fsNode = makeFsNode("1");
    const fsnodeList = { selectFsNode: vi.fn() };
    const li = renderItem(fsnodeList, fsNode);

    click(li);

    expect(fsnodeList.selectFsNode).toHaveBeenCalledWith(fsNode, { additive: false, range: false });
  });

  it("passes additive for a Ctrl-click", () => {
    const fsNode = makeFsNode("1");
    const fsnodeList = { selectFsNode: vi.fn() };
    const li = renderItem(fsnodeList, fsNode);

    click(li, { ctrlKey: true });

    expect(fsnodeList.selectFsNode).toHaveBeenCalledWith(fsNode, { additive: true, range: false });
  });

  it("passes additive for a Cmd-click on macOS", () => {
    const fsNode = makeFsNode("1");
    const fsnodeList = { selectFsNode: vi.fn() };
    const li = renderItem(fsnodeList, fsNode);

    click(li, { metaKey: true });

    expect(fsnodeList.selectFsNode).toHaveBeenCalledWith(fsNode, { additive: true, range: false });
  });

  it("passes range for a Shift-click", () => {
    const fsNode = makeFsNode("1");
    const fsnodeList = { selectFsNode: vi.fn() };
    const li = renderItem(fsnodeList, fsNode);

    click(li, { shiftKey: true });

    expect(fsnodeList.selectFsNode).toHaveBeenCalledWith(fsNode, { additive: false, range: true });
  });
});

describe("FsNodeItemView roving focus", () => {
  it("keeps exactly one tabbable row, defaulting to the first", () => {
    const first = makeFsNode("1");
    const second = makeFsNode("2");
    const fsnodeList = { cursorId: null, elements: [first, second], selectFsNode: vi.fn() };

    const [firstRow, secondRow] = renderItems(fsnodeList, [first, second]);

    expect(firstRow.getAttribute("tabindex")).toBe("0");
    expect(secondRow.getAttribute("tabindex")).toBe("-1");
  });

  it("moves the tab stop to the cursor row", () => {
    const first = makeFsNode("1");
    const second = makeFsNode("2");
    const fsnodeList = { cursorId: "2", elements: [first, second], selectFsNode: vi.fn() };

    const [firstRow, secondRow] = renderItems(fsnodeList, [first, second]);

    expect(firstRow.getAttribute("tabindex")).toBe("-1");
    expect(secondRow.getAttribute("tabindex")).toBe("0");
  });

  it("focuses the cursor row when the service requests it", () => {
    const first = makeFsNode("1");
    const second = makeFsNode("2");
    const fsnodeList = {
      cursorId: "2",
      cursorFocusPending: true,
      elements: [first, second],
      selectFsNode: vi.fn(),
    };

    const [, secondRow] = renderItems(fsnodeList, [first, second]);

    expect(document.activeElement).toBe(secondRow);
    expect(fsnodeList.cursorFocusPending).toBe(false);
  });
});
