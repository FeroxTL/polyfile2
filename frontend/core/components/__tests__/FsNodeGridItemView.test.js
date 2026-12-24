// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { FsNodeGridItemView } from "../FsNodeGridItemView";

const makeFsNode = (id = "1", overrides = {}) => ({
  id,
  name: `${id}.txt`,
  type: "file",
  selected: false,
  ...overrides,
});

const renderTile = (fsnodeList, fsNode) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  m.render(root, m(FsNodeGridItemView, { fsnodeList, fsNode }));
  return root.querySelector(".fsnode-grid-item");
};

const renderTiles = (fsnodeList, fsNodes) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  m.render(root, fsNodes.map((fsNode) => m(FsNodeGridItemView, { fsnodeList, fsNode })));
  return Array.from(root.querySelectorAll(".fsnode-grid-item"));
};

const click = (element, init = {}) => {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
};

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("FsNodeGridItemView", () => {
  it("reports tile semantics for assistive technology", () => {
    const tile = renderTile({ selectFsNode: vi.fn() }, makeFsNode("1", { selected: true }));

    expect(tile.getAttribute("role")).toBe("option");
    expect(tile.getAttribute("aria-selected")).toBe("true");
  });

  it("renders the node name as the tile label", () => {
    const tile = renderTile({ selectFsNode: vi.fn() }, makeFsNode("1", { name: "photo.png" }));

    expect(tile.querySelector(".fsnode-grid-label").textContent).toBe("photo.png");
    expect(tile.getAttribute("title")).toBe("photo.png");
  });

  it("passes no modifiers for a plain click", () => {
    const fsNode = makeFsNode("1");
    const fsnodeList = { selectFsNode: vi.fn() };
    const tile = renderTile(fsnodeList, fsNode);

    click(tile);

    expect(fsnodeList.selectFsNode).toHaveBeenCalledWith(fsNode, { additive: false, range: false });
  });

  it("passes additive for a Ctrl-click", () => {
    const fsNode = makeFsNode("1");
    const fsnodeList = { selectFsNode: vi.fn() };
    const tile = renderTile(fsnodeList, fsNode);

    click(tile, { ctrlKey: true });

    expect(fsnodeList.selectFsNode).toHaveBeenCalledWith(fsNode, { additive: true, range: false });
  });

  it("passes additive for a Cmd-click on macOS", () => {
    const fsNode = makeFsNode("1");
    const fsnodeList = { selectFsNode: vi.fn() };
    const tile = renderTile(fsnodeList, fsNode);

    click(tile, { metaKey: true });

    expect(fsnodeList.selectFsNode).toHaveBeenCalledWith(fsNode, { additive: true, range: false });
  });

  it("passes range for a Shift-click", () => {
    const fsNode = makeFsNode("1");
    const fsnodeList = { selectFsNode: vi.fn() };
    const tile = renderTile(fsnodeList, fsNode);

    click(tile, { shiftKey: true });

    expect(fsnodeList.selectFsNode).toHaveBeenCalledWith(fsNode, { additive: false, range: true });
  });

  it("keeps exactly one tabbable tile, defaulting to the first", () => {
    const first = makeFsNode("1");
    const second = makeFsNode("2");
    const fsnodeList = { cursorId: null, elements: [first, second], selectFsNode: vi.fn() };

    const [firstTile, secondTile] = renderTiles(fsnodeList, [first, second]);

    expect(firstTile.getAttribute("tabindex")).toBe("0");
    expect(secondTile.getAttribute("tabindex")).toBe("-1");
  });

  it("moves the tab stop to the cursor tile", () => {
    const first = makeFsNode("1");
    const second = makeFsNode("2");
    const fsnodeList = { cursorId: "2", elements: [first, second], selectFsNode: vi.fn() };

    const [firstTile, secondTile] = renderTiles(fsnodeList, [first, second]);

    expect(firstTile.getAttribute("tabindex")).toBe("-1");
    expect(secondTile.getAttribute("tabindex")).toBe("0");
  });
});
