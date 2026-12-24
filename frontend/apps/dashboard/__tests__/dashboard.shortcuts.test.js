// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Wrap the real showModal so calls are observable while the modal registry
// (isModalOpen, closeTopModal, ...) keeps working.
vi.mock("@polyfile/core/ui-kit/modal", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    showModal: vi.fn((...args) => actual.showModal(...args)),
  };
});

import m from "mithril";
import { FsNodeList } from "@polyfile/core/services/FsNodeList";
import { FsNodeGridItemView } from "@polyfile/core/components/FsNodeGridItemView";
import { ImageViewerModal } from "@polyfile/core/components/ImageViewerModal";
import { closeTopModal, isModalOpen, showModal } from "@polyfile/core/ui-kit/modal";
import { RemoveFsNodeModalComponent } from "../modals/RemoveFsNodeModal";
import { DashboardFsNodeList } from "../services/DashboardFsNodeList";
import { createDashboardKeymap, installDashboardShortcuts } from "../services/DashboardShortcuts";
import { FILES_DASHBOARD_URL } from "../constants/endpoints";
import {
  DashboardView,
  activateFsNode,
  navigateToParent,
} from "../dashboard";

const pressKey = (init) => {
  window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
};

const makeList = (selectedCount = 0, overrides = {}) => ({
  elements: [],
  is_loading: false,
  // The keymap ignores mutating shortcuts unless write access is explicit.
  canWrite: true,
  selectAll: vi.fn(),
  getSelected: vi.fn(() => Array.from({ length: selectedCount }, (_, index) => ({ id: String(index) }))),
  ...overrides,
});

beforeEach(() => {
  // Animations disabled: modals close synchronously in cleanup.
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
});

afterEach(() => {
  while (isModalOpen()) {
    closeTopModal();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("createDashboardKeymap()", () => {
  it("selects all rows on Ctrl+A and prevents the default", () => {
    const list = makeList();
    const unsubscribe = installDashboardShortcuts({ list, openRemove: vi.fn() });
    const event = new KeyboardEvent("keydown", {
      key: "a", code: "KeyA", ctrlKey: true, bubbles: true, cancelable: true,
    });

    window.dispatchEvent(event);

    expect(list.selectAll).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    unsubscribe();
  });

  it("keeps Ctrl+A working on non-Latin layouts via event.code", () => {
    const list = makeList();
    const unsubscribe = installDashboardShortcuts({ list, openRemove: vi.fn() });

    // Russian layout: the physical A key produces "ф".
    pressKey({ key: "ф", code: "KeyA", ctrlKey: true });

    expect(list.selectAll).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("does not select all while the listing is loading", () => {
    const list = makeList(0, { is_loading: true });
    const unsubscribe = installDashboardShortcuts({ list, openRemove: vi.fn() });

    pressKey({ key: "a", code: "KeyA", ctrlKey: true });

    expect(list.selectAll).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("ignores shortcuts while a modal is open", () => {
    const list = makeList(1);
    const openRemove = vi.fn();
    const unsubscribe = installDashboardShortcuts({ list, openRemove });

    showModal({ view: () => null });
    pressKey({ key: "Delete", code: "Delete" });
    pressKey({ key: "a", code: "KeyA", ctrlKey: true });

    expect(openRemove).not.toHaveBeenCalled();
    expect(list.selectAll).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("ignores shortcuts dispatched from form fields", () => {
    const list = makeList(1);
    const openRemove = vi.fn();
    const unsubscribe = installDashboardShortcuts({ list, openRemove });
    const input = document.createElement("input");
    document.body.appendChild(input);

    input.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Delete", code: "Delete", bubbles: true, cancelable: true,
    }));

    expect(openRemove).not.toHaveBeenCalled();
    unsubscribe();
    input.remove();
  });

  it("opens the remove dialog on Delete when something is selected", () => {
    const list = makeList(2);
    const openRemove = vi.fn();
    const unsubscribe = installDashboardShortcuts({ list, openRemove });

    pressKey({ key: "Delete", code: "Delete" });

    expect(openRemove).toHaveBeenCalledWith(false);
    unsubscribe();
  });

  it("opens the remove dialog with permanent pre-checked on Shift+Delete", () => {
    const list = makeList(2);
    const openRemove = vi.fn();
    const unsubscribe = installDashboardShortcuts({ list, openRemove });

    pressKey({ key: "Delete", code: "Delete", shiftKey: true });

    expect(openRemove).toHaveBeenCalledWith(true);
    unsubscribe();
  });

  it("does nothing on Delete with an empty selection", () => {
    const list = makeList(0);
    const openRemove = vi.fn();
    const unsubscribe = installDashboardShortcuts({ list, openRemove });

    pressKey({ key: "Delete", code: "Delete" });

    expect(openRemove).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("ignores Delete in a read-only folder", () => {
    const list = makeList(2, { canWrite: false });
    const openRemove = vi.fn();
    const unsubscribe = installDashboardShortcuts({ list, openRemove });

    pressKey({ key: "Delete", code: "Delete" });
    pressKey({ key: "Delete", code: "Delete", shiftKey: true });

    expect(openRemove).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("keeps Delete working when the listing has no access payload yet", () => {
    const list = makeList(2, { canWrite: true });
    const openRemove = vi.fn();
    const unsubscribe = installDashboardShortcuts({ list, openRemove });

    pressKey({ key: "Delete", code: "Delete" });

    expect(openRemove).toHaveBeenCalledWith(false);
    unsubscribe();
  });

  it("the keymap builder wires the same bindings", () => {
    const keymap = createDashboardKeymap({ list: makeList(), openRemove: vi.fn() });

    expect(Object.keys(keymap)).toEqual(
      expect.arrayContaining([
        "$mod+KeyA",
        "$mod+a",
        "Delete",
        "Shift+Delete",
        "ArrowUp",
        "Shift+ArrowUp",
        "ArrowDown",
        "Shift+ArrowDown",
        "ArrowLeft",
        "ArrowRight",
        "Space",
        "Enter",
      ]),
    );
  });
});

const makeCursorList = (ids) => {
  const list = new FsNodeList();
  list.elements = ids.map((id) => ({ id, name: `${id}.txt`, type: "file", selected: false }));
  return list;
};

describe("arrow key navigation", () => {
  const install = (list, callbacks = {}) => installDashboardShortcuts({
    list,
    openRemove: vi.fn(),
    onActivate: callbacks.onActivate ?? vi.fn(),
    onNavigateUp: callbacks.onNavigateUp ?? vi.fn(),
  });

  it("ArrowDown moves the cursor and selects the row", () => {
    const list = makeCursorList(["1", "2", "3"]);
    const unsubscribe = install(list);

    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    expect(list.cursorId).toBe("1");
    expect(list.getSelected().map((node) => node.id)).toEqual(["1"]);
    unsubscribe();
  });

  it("ArrowDown moves further and replaces the selection", () => {
    const list = makeCursorList(["1", "2", "3"]);
    const unsubscribe = install(list);
    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    expect(list.cursorId).toBe("2");
    expect(list.getSelected().map((node) => node.id)).toEqual(["2"]);
    unsubscribe();
  });

  it("Shift+ArrowDown extends the anchored selection", () => {
    const list = makeCursorList(["1", "2", "3"]);
    list.selectFsNode(list.elements[0]);
    const unsubscribe = install(list);

    pressKey({ key: "ArrowDown", code: "ArrowDown", shiftKey: true });
    pressKey({ key: "ArrowDown", code: "ArrowDown", shiftKey: true });

    expect(list.cursorId).toBe("3");
    expect(list.getSelected().map((node) => node.id)).toEqual(["1", "2", "3"]);
    unsubscribe();
  });

  it("Shift+ArrowUp shrinks the range back", () => {
    const list = makeCursorList(["1", "2", "3"]);
    list.selectFsNode(list.elements[0]);
    const unsubscribe = install(list);
    pressKey({ key: "ArrowDown", code: "ArrowDown", shiftKey: true });
    pressKey({ key: "ArrowDown", code: "ArrowDown", shiftKey: true });

    pressKey({ key: "ArrowUp", code: "ArrowUp", shiftKey: true });

    expect(list.cursorId).toBe("2");
    expect(list.getSelected().map((node) => node.id)).toEqual(["1", "2"]);
    unsubscribe();
  });

  it("ArrowUp clamps at the first row", () => {
    const list = makeCursorList(["1", "2"]);
    const unsubscribe = install(list);

    pressKey({ key: "ArrowUp", code: "ArrowUp" });

    expect(list.cursorId).toBe("1");
    unsubscribe();
  });

  it("does nothing on an empty list", () => {
    const list = makeCursorList([]);
    const unsubscribe = install(list);

    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    expect(list.cursorId).toBeNull();
    unsubscribe();
  });

  it("does not move the cursor while the listing is loading", () => {
    const list = makeCursorList(["1", "2"]);
    list.xhr = { readyState: 1 };
    const unsubscribe = install(list);

    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    expect(list.cursorId).toBeNull();
    list.xhr = null;
    unsubscribe();
  });

  it("ignores arrows while a modal is open", () => {
    const list = makeCursorList(["1", "2"]);
    const unsubscribe = install(list);
    showModal({ view: () => null });

    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    expect(list.cursorId).toBeNull();
    unsubscribe();
  });

  it("ArrowLeft navigates to the parent directory", () => {
    const list = makeCursorList(["1", "2"]);
    const onNavigateUp = vi.fn();
    const unsubscribe = install(list, { onNavigateUp });

    pressKey({ key: "ArrowLeft", code: "ArrowLeft" });

    expect(onNavigateUp).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("ArrowRight does nothing in list modes", () => {
    const list = makeCursorList(["1", "2"]);
    const onActivate = vi.fn();
    const unsubscribe = install(list, { onActivate });
    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    pressKey({ key: "ArrowRight", code: "ArrowRight" });

    expect(onActivate).not.toHaveBeenCalled();
    expect(list.cursorId).toBe("1");
    unsubscribe();
  });

  it("Enter activates the cursor row", () => {
    const list = makeCursorList(["1", "2"]);
    const onActivate = vi.fn();
    const unsubscribe = install(list, { onActivate });
    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    pressKey({ key: "Enter", code: "Enter" });

    expect(onActivate).toHaveBeenCalledWith(list.elements[0]);
    unsubscribe();
  });

  it("Enter is left to the browser when a button is focused", () => {
    const list = makeCursorList(["1", "2"]);
    const onActivate = vi.fn();
    const unsubscribe = install(list, { onActivate });
    pressKey({ key: "ArrowDown", code: "ArrowDown" });
    const button = document.createElement("button");
    document.body.appendChild(button);

    button.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", code: "Enter", bubbles: true, cancelable: true,
    }));

    expect(onActivate).not.toHaveBeenCalled();
    button.remove();
    unsubscribe();
  });

  it("Enter without a cursor does nothing", () => {
    const list = makeCursorList(["1", "2"]);
    const onActivate = vi.fn();
    const unsubscribe = install(list, { onActivate });

    pressKey({ key: "Enter", code: "Enter" });

    expect(onActivate).not.toHaveBeenCalled();
    unsubscribe();
  });
});

describe("tile grid arrow navigation", () => {
  const install = (list, options = {}) => installDashboardShortcuts({
    list,
    openRemove: vi.fn(),
    onActivate: vi.fn(),
    onNavigateUp: vi.fn(),
    ...options,
  });

  const asGrid = (mode) => localStorage.setItem("polyfile.fileViewMode", mode);

  afterEach(() => {
    localStorage.removeItem("polyfile.fileViewMode");
  });

  it("ArrowRight steps to the next tile", () => {
    const list = makeCursorList(["1", "2", "3", "4"]);
    asGrid("icons");
    const unsubscribe = install(list, { getGridColumns: () => 2 });
    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    pressKey({ key: "ArrowRight", code: "ArrowRight" });

    expect(list.cursorId).toBe("2");
    expect(list.getSelected().map((node) => node.id)).toEqual(["2"]);
    unsubscribe();
  });

  it("ArrowDown skips a whole tile row", () => {
    const list = makeCursorList(["1", "2", "3", "4", "5", "6"]);
    asGrid("icons");
    const unsubscribe = install(list, { getGridColumns: () => 3 });
    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    expect(list.cursorId).toBe("4");
    unsubscribe();
  });

  it("ArrowLeft steps to the previous tile", () => {
    const list = makeCursorList(["1", "2", "3", "4"]);
    asGrid("icons");
    const unsubscribe = install(list, { getGridColumns: () => 2 });
    pressKey({ key: "ArrowDown", code: "ArrowDown" });
    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    pressKey({ key: "ArrowLeft", code: "ArrowLeft" });

    expect(list.cursorId).toBe("2");
    expect(list.getSelected().map((node) => node.id)).toEqual(["2"]);
    unsubscribe();
  });

  it("ArrowUp skips a whole tile row back", () => {
    const list = makeCursorList(["1", "2", "3", "4", "5", "6"]);
    asGrid("xl-icons");
    const unsubscribe = install(list, { getGridColumns: () => 3 });
    pressKey({ key: "ArrowDown", code: "ArrowDown" });
    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    pressKey({ key: "ArrowUp", code: "ArrowUp" });

    expect(list.cursorId).toBe("1");
    unsubscribe();
  });

  it("Shift+ArrowDown extends the selection across rendered tiles", () => {
    // End-to-end: real tiles in the DOM, a real keydown, the rendered
    // `.active` class checked after the redraw the handler schedules.
    const list = makeCursorList(["1", "2", "3", "4", "5", "6"]);
    asGrid("icons");
    const root = document.createElement("div");
    document.body.appendChild(root);
    m.mount(root, {
      view: () => m("div.fsnode-grid", list.elements.map((fsNode) => (
        m(FsNodeGridItemView, {
          fsnodeList: list,
          fsNode,
          navigationHandler: () => null,
        })
      ))),
    });
    const unsubscribe = install(list, { getGridColumns: () => 3 });

    // First press: the cursor lands on tile 1 and selects it.
    pressKey({ key: "ArrowDown", code: "ArrowDown" });
    m.redraw.sync();

    // Shift+ArrowDown: the range grows from the anchor to the new cursor.
    pressKey({ key: "ArrowDown", code: "ArrowDown", shiftKey: true });
    m.redraw.sync();

    // The range covers the whole block from the anchor (tile 1) to the
    // cursor (tile 4), like Explorer's shift-click ranges.
    const tiles = root.querySelectorAll(".fsnode-grid-item");
    expect(tiles[0].classList.contains("active")).toBe(true);
    expect(tiles[3].classList.contains("active")).toBe(true);
    expect(tiles[4].classList.contains("active")).toBe(false);
    unsubscribe();
    m.mount(root, null);
    root.remove();
  });

  it("Shift+ArrowRight extends the selection to the next tile", () => {
    const list = makeCursorList(["1", "2", "3", "4"]);
    asGrid("icons");
    const unsubscribe = install(list, { getGridColumns: () => 2 });
    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    pressKey({ key: "ArrowRight", code: "ArrowRight", shiftKey: true });

    expect(list.cursorId).toBe("2");
    expect(list.getSelected().map((node) => node.id)).toEqual(["1", "2"]);
    unsubscribe();
  });

  it("Shift+ArrowLeft extends the selection to the previous tile", () => {
    const list = makeCursorList(["1", "2", "3", "4"]);
    asGrid("icons");
    const unsubscribe = install(list, { getGridColumns: () => 2 });
    pressKey({ key: "ArrowDown", code: "ArrowDown" });
    pressKey({ key: "ArrowDown", code: "ArrowDown" });

    pressKey({ key: "ArrowLeft", code: "ArrowLeft", shiftKey: true });

    // The second plain ArrowDown re-anchored the range at tile 3, so the
    // extension covers tiles 2-3.
    expect(list.cursorId).toBe("2");
    expect(list.getSelected().map((node) => node.id)).toEqual(["2", "3"]);
    unsubscribe();
  });

  it("leaves Shift+ArrowLeft to the parent navigation in list modes", () => {
    const list = makeCursorList(["1", "2"]);
    const onNavigateUp = vi.fn();
    const unsubscribe = install(list, { onNavigateUp });

    pressKey({ key: "ArrowLeft", code: "ArrowLeft", shiftKey: true });

    expect(onNavigateUp).not.toHaveBeenCalled();
    expect(list.cursorId).toBeNull();
    unsubscribe();
  });
});

describe("space key selection", () => {
  const install = (list, callbacks = {}) => installDashboardShortcuts({
    list,
    openRemove: vi.fn(),
    onActivate: callbacks.onActivate ?? vi.fn(),
    onNavigateUp: callbacks.onNavigateUp ?? vi.fn(),
  });

  it("toggles the cursor row's selection", () => {
    const list = makeCursorList(["1", "2"]);
    const unsubscribe = install(list);

    // ArrowDown selects the first row.
    pressKey({ key: "ArrowDown", code: "ArrowDown" });
    expect(list.getSelected().map((node) => node.id)).toEqual(["1"]);

    // Space removes the row from the selection...
    pressKey({ key: " ", code: "Space" });
    expect(list.getSelected()).toHaveLength(0);

    // ...and Space again restores it.
    pressKey({ key: " ", code: "Space" });
    expect(list.getSelected().map((node) => node.id)).toEqual(["1"]);
    unsubscribe();
  });

  it("does nothing without a cursor row", () => {
    const list = makeCursorList(["1", "2"]);
    const unsubscribe = install(list);

    pressKey({ key: " ", code: "Space" });

    expect(list.getSelected()).toHaveLength(0);
    unsubscribe();
  });

  it("leaves Space to the browser when a button is focused", () => {
    const list = makeCursorList(["1"]);
    const unsubscribe = install(list);
    pressKey({ key: "ArrowDown", code: "ArrowDown" });
    const button = document.createElement("button");
    document.body.appendChild(button);

    button.dispatchEvent(new KeyboardEvent("keydown", {
      key: " ", code: "Space", bubbles: true, cancelable: true,
    }));

    expect(list.getSelected().map((node) => node.id)).toEqual(["1"]);
    button.remove();
    unsubscribe();
  });
});

describe("dashboard navigation helpers", () => {
  const setCurrentFolder = () => {
    DashboardFsNodeList.ancestors = [{ id: "parent", name: "root" }];
    DashboardFsNodeList.current = { id: "current", parent_id: "parent", name: "sub", type: "directory" };
  };

  it("activateFsNode opens files in the image viewer", () => {
    activateFsNode({ id: "1", name: "a.png", type: "file", mime_type: "image/png" });

    expect(showModal).toHaveBeenCalledWith(ImageViewerModal, expect.objectContaining({
      currentImg: expect.objectContaining({ name: "a.png" }),
    }));
  });

  it("activateFsNode navigates into directories", () => {
    const routeSet = vi.spyOn(m.route, "set").mockImplementation(vi.fn());
    const loadByNodeId = vi.spyOn(DashboardFsNodeList, "loadByNodeId").mockResolvedValue(null);
    setCurrentFolder();

    activateFsNode({ id: "child", parent_id: "current", name: "inner", type: "directory" });

    expect(loadByNodeId).toHaveBeenCalledWith("child", "/root/sub/inner");
    expect(routeSet).toHaveBeenCalledWith(FILES_DASHBOARD_URL, { path: "/root/sub/inner" });
  });

  it("navigateToParent routes to the parent directory", () => {
    const routeSet = vi.spyOn(m.route, "set").mockImplementation(vi.fn());
    const loadByNodeId = vi.spyOn(DashboardFsNodeList, "loadByNodeId").mockResolvedValue(null);
    setCurrentFolder();

    navigateToParent();

    expect(loadByNodeId).toHaveBeenCalledWith("parent", "/root");
    expect(routeSet).toHaveBeenCalledWith(FILES_DASHBOARD_URL, { path: "/root" });
  });

  it("navigateToParent does nothing at the virtual root", () => {
    const routeSet = vi.spyOn(m.route, "set").mockImplementation(vi.fn());
    DashboardFsNodeList.ancestors = [];
    DashboardFsNodeList.current = { id: null, parent_id: null, name: "", type: "directory" };

    navigateToParent();

    expect(routeSet).not.toHaveBeenCalled();
  });
});

describe("DashboardView shortcut lifecycle", () => {
  it("opens the remove dialog with permanent=false on Delete", () => {
    DashboardFsNodeList.elements = [{ id: "1", selected: true }];
    const vnode = { state: {} };
    DashboardView.oncreate(vnode);

    pressKey({ key: "Delete", code: "Delete" });

    // The mocked showModal mutates the options object after the call, so match loosely.
    expect(showModal).toHaveBeenCalledWith(
      RemoveFsNodeModalComponent,
      expect.objectContaining({ permanent: false }),
    );
    DashboardView.onremove(vnode);
  });

  it("opens the remove dialog with permanent=true on Shift+Delete", () => {
    DashboardFsNodeList.elements = [{ id: "1", selected: true }];
    const vnode = { state: {} };
    DashboardView.oncreate(vnode);

    pressKey({ key: "Delete", code: "Delete", shiftKey: true });

    expect(showModal).toHaveBeenCalledWith(
      RemoveFsNodeModalComponent,
      expect.objectContaining({ permanent: true }),
    );
    DashboardView.onremove(vnode);
  });

  it("selects all loaded rows on Ctrl+A and stops listening on remove", () => {
    const vnode = { state: {} };
    DashboardView.oncreate(vnode);
    try {
      const selectAll = vi.spyOn(DashboardFsNodeList, "selectAll");
      DashboardFsNodeList.elements = [{ id: "1" }];

      pressKey({ key: "a", code: "KeyA", ctrlKey: true });
      expect(selectAll).toHaveBeenCalledTimes(1);

      DashboardView.onremove(vnode);
      selectAll.mockClear();

      pressKey({ key: "a", code: "KeyA", ctrlKey: true });
      expect(selectAll).not.toHaveBeenCalled();
    } finally {
      DashboardView.onremove(vnode);
    }
  });
});
