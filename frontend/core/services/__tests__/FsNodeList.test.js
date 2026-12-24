import { afterEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { FsNodeList, makeServerComparator } from "../FsNodeList";

describe("makeServerComparator()", () => {
  it("sorts shared folder links together with directories", () => {
    const comparator = makeServerComparator("name", "asc");
    const alias = { name: "S", type: "symlink" };
    const directory = { name: "zeta", type: "directory" };
    const file = { name: "aaa", type: "file" };

    expect(comparator(alias, directory)).toBeLessThanOrEqual(0);
    expect(comparator(alias, file)).toBeLessThan(0);
  });
});

describe("FsNodeList.load()", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stores the ancestors from the response", async () => {
    vi.spyOn(m, "request").mockResolvedValue({
      current: {
        id: "22222222-2222-2222-2222-222222222222",
        parent_id: "11111111-1111-1111-1111-111111111111",
        name: "sub",
        type: "directory",
      },
      ancestors: [{ id: "11111111-1111-1111-1111-111111111111", name: "root" }],
      children: [],
    });
    const list = new FsNodeList();

    await list.load("/api/v1/fs-node/", { path: "/root/sub" });

    expect(list.current.id).toBe("22222222-2222-2222-2222-222222222222");
    expect(list.ancestors).toEqual([
      { id: "11111111-1111-1111-1111-111111111111", name: "root" },
    ]);
  });

  it("defaults ancestors to an empty list when the key is absent", async () => {
    vi.spyOn(m, "request").mockResolvedValue({
      current: { id: null, parent_id: null, name: "", type: "directory" },
      children: [],
    });
    const list = new FsNodeList();

    await list.load("/api/v1/fs-node/", { path: "/" });

    expect(list.ancestors).toEqual([]);
  });

  it("derives the current path from ancestors and name", async () => {
    vi.spyOn(m, "request").mockResolvedValue({
      current: {
        id: "22222222-2222-2222-2222-222222222222",
        parent_id: "11111111-1111-1111-1111-111111111111",
        name: "sub",
        type: "directory",
      },
      ancestors: [{ id: "11111111-1111-1111-1111-111111111111", name: "root" }],
      children: [],
    });
    const list = new FsNodeList();

    await list.load("/api/v1/fs-node/", { path: "/root/sub" });

    expect(list.path).toBe("/root/sub");
    expect(list.pathSegments).toEqual(["root", "sub"]);
    expect(list.breadcrumbNodes.map((node) => node.id)).toEqual([
      "11111111-1111-1111-1111-111111111111",
      "22222222-2222-2222-2222-222222222222",
    ]);
    // The path is derived for the list, it is not part of the node itself.
    expect(list.current.path).toBeUndefined();
  });

  it("derives '/' for the virtual root", async () => {
    vi.spyOn(m, "request").mockResolvedValue({
      current: { id: null, parent_id: null, name: "", type: "directory" },
      ancestors: [],
      children: [],
    });
    const list = new FsNodeList();

    await list.load("/api/v1/fs-node/", { path: "/" });

    expect(list.path).toBe("/");
    expect(list.pathSegments).toEqual([]);
    expect(list.breadcrumbNodes).toEqual([]);
  });

  it("derives '/' for the masked share root", async () => {
    vi.spyOn(m, "request").mockResolvedValue({
      current: { id: "33333333-3333-3333-3333-333333333333", parent_id: null, name: "shared", type: "directory" },
      ancestors: [],
      children: [],
    });
    const list = new FsNodeList();
    list.stripShareRoot = true;

    await list.load("/api/shares/detail/token/", {});

    expect(list.path).toBe("/");
    expect(list.pathSegments).toEqual([]);
    expect(list.breadcrumbNodes).toEqual([]);
  });

  it("hides the share root name in nested paths", async () => {
    vi.spyOn(m, "request").mockResolvedValue({
      current: {
        id: "22222222-2222-2222-2222-222222222222",
        parent_id: "33333333-3333-3333-3333-333333333333",
        name: "sub",
        type: "directory",
      },
      ancestors: [{ id: "33333333-3333-3333-3333-333333333333", name: "shared" }],
      children: [],
    });
    const list = new FsNodeList();
    list.stripShareRoot = true;

    await list.load("/api/shares/detail/token/", {});

    expect(list.path).toBe("/sub");
    expect(list.pathSegments).toEqual(["sub"]);
  });
});

describe("FsNodeList.canWrite", () => {
  const loadCurrent = async (current) => {
    vi.spyOn(m, "request").mockResolvedValue({
      current,
      ancestors: [],
      children: [],
    });
    const list = new FsNodeList();
    await list.load("/api/v1/fs-node/", { path: "/" });
    return list;
  };

  it("is enabled for the owner and the editor of a shared folder", async () => {
    expect((await loadCurrent({ access: { role: "owner", can_write: true } })).canWrite).toBe(true);
    expect((await loadCurrent({ access: { role: "editor", can_write: true } })).canWrite).toBe(true);
  });

  it("is disabled for a viewer-only shared folder", async () => {
    const list = await loadCurrent({ access: { role: "viewer", can_write: false } });
    expect(list.canWrite).toBe(false);
  });

  it("stays enabled while the access payload has not loaded yet", async () => {
    expect((await loadCurrent({})).canWrite).toBe(true);
    expect(new FsNodeList().canWrite).toBe(true);
  });
});

const makeChild = (id, name, overrides = {}) => ({
  id,
  parent_id: "parent",
  name,
  type: "file",
  ...overrides,
});

const CURRENT_NODE = { id: "current", parent_id: null, name: "folder", type: "directory" };

const loadPage = (children, nextCursor = null) => ({
  current: CURRENT_NODE,
  ancestors: [],
  children,
  next_cursor: nextCursor,
});

const requestParams = (spy, index) => spy.mock.calls[index][1].params;

describe("FsNodeList pagination", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("requests the default page and stores next_cursor", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue(
      loadPage([makeChild("1", "b.txt")], "cursor-1"),
    );
    const list = new FsNodeList();

    await list.load("/api/v1/fs-node/", { path: "/folder" });

    expect(requestParams(request, 0)).toEqual({
      path: "/folder",
      limit: 200,
      sort: "name",
      order: "asc",
    });
    expect(list.hasMore).toBe(true);
    expect(list.nextCursor).toBe("cursor-1");
  });

  it("keeps the server order for paginated listings", async () => {
    vi.spyOn(m, "request").mockResolvedValue(
      loadPage([makeChild("1", "b.txt"), makeChild("2", "a.txt")]),
    );
    const list = new FsNodeList();

    await list.load("/api/v1/fs-node/", { path: "/folder" });

    expect(list.elements.map((node) => node.name)).toEqual(["b.txt", "a.txt"]);
    expect(list.hasMore).toBe(false);
  });

  it("appends the next page and skips duplicate ids", async () => {
    const request = vi.spyOn(m, "request")
      .mockResolvedValueOnce(loadPage([makeChild("1", "a.txt")], "cursor-1"))
      .mockResolvedValueOnce(loadPage([
        makeChild("1", "a.txt"),
        makeChild("2", "b.txt"),
      ]));
    const list = new FsNodeList();
    await list.load("/api/v1/fs-node/", { path: "/folder" });

    await list.loadMore();

    expect(list.elements.map((node) => node.id)).toEqual(["1", "2"]);
    expect(list.hasMore).toBe(false);
    expect(requestParams(request, 1)).toEqual({
      path: "/folder",
      limit: 200,
      sort: "name",
      order: "asc",
      cursor: "cursor-1",
    });
  });

  it("does nothing when the last page has no cursor", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue(loadPage([makeChild("1", "a.txt")]));
    const list = new FsNodeList();
    await list.load("/api/v1/fs-node/", { path: "/folder" });

    await list.loadMore();

    expect(request).toHaveBeenCalledTimes(1);
  });

  it("ignores a second loadMore while one is in flight", async () => {
    let resolvePage = null;
    const pending = new Promise((resolve) => { resolvePage = resolve; });
    const request = vi.spyOn(m, "request")
      .mockResolvedValueOnce(loadPage([makeChild("1", "a.txt")], "cursor-1"))
      .mockReturnValueOnce(pending);
    const list = new FsNodeList();
    await list.load("/api/v1/fs-node/", { path: "/folder" });

    const first = list.loadMore();
    const second = list.loadMore();
    resolvePage(loadPage([makeChild("2", "b.txt")]));
    await Promise.all([first, second]);

    expect(request).toHaveBeenCalledTimes(2);
    expect(list.isLoadingMore).toBe(false);
  });

  it("keeps loaded rows when loadMore fails", async () => {
    const error = { code: 500, message: "Server error" };
    vi.spyOn(m, "request")
      .mockResolvedValueOnce(loadPage([makeChild("1", "a.txt")], "cursor-1"))
      .mockRejectedValueOnce(error);
    const list = new FsNodeList();
    await list.load("/api/v1/fs-node/", { path: "/folder" });

    await list.loadMore();

    expect(list.elements.map((node) => node.id)).toEqual(["1"]);
    expect(list.loadMoreError).toBe(error);
    expect(list.isLoadingMore).toBe(false);
    expect(list.nextCursor).toBe("cursor-1");
  });

  it("restarts the listing after a stale-cursor 400", async () => {
    const request = vi.spyOn(m, "request")
      .mockResolvedValueOnce(loadPage([makeChild("1", "a.txt")], "cursor-1"))
      .mockRejectedValueOnce({ code: 400 })
      .mockResolvedValueOnce(loadPage([makeChild("2", "b.txt")]));
    const list = new FsNodeList();
    await list.load("/api/v1/fs-node/", { path: "/folder" });

    await list.loadMore();

    await vi.waitFor(() => {
      expect(list.elements.map((node) => node.id)).toEqual(["2"]);
    });
    expect(request).toHaveBeenCalledTimes(3);
    expect(list.loadMoreError).toBeNull();
    expect(list.hasMore).toBe(false);
  });

  it("setSort reloads the first page with the new order", async () => {
    const request = vi.spyOn(m, "request")
      .mockResolvedValueOnce(loadPage([makeChild("1", "a.txt")], "cursor-1"))
      .mockResolvedValueOnce(loadPage([makeChild("2", "big.bin")]));
    const list = new FsNodeList();
    await list.load("/api/v1/fs-node/", { path: "/folder", extra: "kept" });

    await list.setSort("size", "desc");

    expect(list.sort).toBe("size");
    expect(list.order).toBe("desc");
    expect(requestParams(request, 1)).toEqual({
      path: "/folder",
      extra: "kept",
      limit: 200,
      sort: "size",
      order: "desc",
    });
    expect(list.hasMore).toBe(false);
  });

  it("skips pagination params and sorts client-side when serverSideSort is off", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue(
      loadPage([makeChild("2", "b.txt"), makeChild("1", "a.txt")]),
    );
    const list = new FsNodeList();
    list.serverSideSort = false;

    await list.load("/api/shares/detail/token/", {});

    expect(request.mock.calls[0][1].params).toEqual({});
    expect(list.elements.map((node) => node.name)).toEqual(["a.txt", "b.txt"]);
  });

  it("orders optimistic inserts like the server for the active sort", () => {
    const list = new FsNodeList();
    list.sort = "size";
    list.order = "desc";
    list.elements = [makeChild("1", "big.bin", { size: 100 })];

    list.addFsNode(makeChild("2", "small.bin", { size: 1 }));
    list.addFsNode(makeChild("1", "big.bin", { size: 100 }));

    expect(list.elements.map((node) => node.name)).toEqual(["big.bin", "small.bin"]);
  });
});

const makeSelectList = (ids) => {
  const list = new FsNodeList();
  list.elements = ids.map((id) => makeChild(id, `${id}.txt`));
  return list;
};

describe("FsNodeList selection", () => {
  it("replaces the selection on a plain click and anchors it", () => {
    const list = makeSelectList(["1", "2", "3"]);
    const [, second] = list.elements;

    list.selectFsNode(second);

    expect(list.getSelected()).toEqual([second]);
    expect(list.selectionAnchorId).toBe("2");
  });

  it("clears the selection when called without a node", () => {
    const list = makeSelectList(["1", "2"]);
    list.selectFsNode(list.elements[0]);
    list.selectFsNode(list.elements[1], { additive: true });

    list.selectFsNode();

    expect(list.getSelected()).toEqual([]);
    expect(list.selectionAnchorId).toBeNull();
  });

  it("toggles a node on an additive click", () => {
    const list = makeSelectList(["1", "2", "3"]);

    list.selectFsNode(list.elements[0]);
    list.selectFsNode(list.elements[1], { additive: true });
    expect(list.getSelected().map((node) => node.id)).toEqual(["1", "2"]);

    // Clicking a selected node again removes it from the selection.
    list.selectFsNode(list.elements[0], { additive: true });
    expect(list.getSelected().map((node) => node.id)).toEqual(["2"]);
    expect(list.selectionAnchorId).toBe("1");
  });

  it("selects the range from the anchor on a shift-click", () => {
    const list = makeSelectList(["1", "2", "3", "4"]);

    list.selectFsNode(list.elements[1]);
    list.selectFsNode(list.elements[3], { range: true });

    expect(list.getSelected().map((node) => node.id)).toEqual(["2", "3", "4"]);
  });

  it("selects the range backwards from the anchor", () => {
    const list = makeSelectList(["1", "2", "3", "4"]);

    list.selectFsNode(list.elements[2]);
    list.selectFsNode(list.elements[0], { range: true });

    expect(list.getSelected().map((node) => node.id)).toEqual(["1", "2", "3"]);
  });

  it("falls back to a plain click on a shift-click without an anchor", () => {
    const list = makeSelectList(["1", "2", "3"]);

    list.selectFsNode(list.elements[2], { range: true });

    expect(list.getSelected().map((node) => node.id)).toEqual(["3"]);
  });

  it("unions the range on a Ctrl+Shift-click", () => {
    const list = makeSelectList(["1", "2", "3", "4", "5"]);

    list.selectFsNode(list.elements[0], { additive: true });
    list.selectFsNode(list.elements[3], { range: true });

    // The range is unioned into the existing selection.
    expect(list.getSelected().map((node) => node.id)).toEqual(["1", "2", "3", "4"]);
  });

  it("keeps the anchor so repeated shift-clicks extend from the same base", () => {
    const list = makeSelectList(["1", "2", "3", "4"]);

    list.selectFsNode(list.elements[1]);
    list.selectFsNode(list.elements[2], { range: true });
    list.selectFsNode(list.elements[3], { range: true });

    expect(list.getSelected().map((node) => node.id)).toEqual(["2", "3", "4"]);
  });

  it("selects every loaded row", () => {
    const list = makeSelectList(["1", "2", "3"]);

    list.selectAll();

    expect(list.getSelected()).toHaveLength(3);
  });

  it("resets the anchor together with the selection", () => {
    const list = makeSelectList(["1", "2"]);
    list.selectFsNode(list.elements[0]);

    list.clearSelection();

    expect(list.getSelected()).toEqual([]);
    expect(list.selectionAnchorId).toBeNull();
  });

  it("clears the selection and anchor when a new directory loads", async () => {
    vi.spyOn(m, "request").mockResolvedValue(loadPage([makeChild("9", "new.txt")]));
    const list = makeSelectList(["1", "2"]);
    list.selectFsNode(list.elements[0]);

    await list.load("/api/v1/fs-node/", { path: "/folder" });

    expect(list.getSelected()).toEqual([]);
    expect(list.selectionAnchorId).toBeNull();
  });
});

describe("FsNodeList keyboard cursor", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("starts at the first row when no cursor exists", () => {
    const list = makeSelectList(["1", "2", "3"]);

    expect(list.moveCursor(1).id).toBe("1");
    expect(list.cursorNode).toBe(list.elements[0]);
    // Keyboard moves request DOM focus on the next render.
    expect(list.cursorFocusPending).toBe(true);
  });

  it("starts at the first row for upward moves as well", () => {
    const list = makeSelectList(["1", "2", "3"]);

    expect(list.moveCursor(-1).id).toBe("1");
  });

  it("moves down and up from a cursor set by a click", () => {
    const list = makeSelectList(["1", "2", "3"]);
    list.selectFsNode(list.elements[1]);

    expect(list.moveCursor(1).id).toBe("3");
    expect(list.moveCursor(-1).id).toBe("2");
  });

  it("clamps at the edges", () => {
    const list = makeSelectList(["1", "2", "3"]);
    list.selectFsNode(list.elements[2]);

    expect(list.moveCursor(1).id).toBe("3");
    expect(list.moveCursor(-3).id).toBe("1");
  });

  it("returns null for an empty list", () => {
    const list = new FsNodeList();

    expect(list.moveCursor(1)).toBeNull();
  });

  it("falls back to the first row when the cursor row disappeared", () => {
    const list = makeSelectList(["1", "2", "3"]);
    list.setCursor({ id: "gone" });
    expect(list.cursorNode).toBeNull();

    expect(list.moveCursor(1).id).toBe("1");
  });

  it("clicks move the cursor without requesting focus", () => {
    const list = makeSelectList(["1", "2", "3"]);
    list.selectFsNode(list.elements[2]);

    expect(list.cursorId).toBe("3");
    expect(list.cursorNode).toBe(list.elements[2]);
    expect(list.cursorFocusPending).toBe(false);
  });

  it("range clicks move the cursor but keep the anchor", () => {
    const list = makeSelectList(["1", "2", "3", "4"]);
    list.selectFsNode(list.elements[1]);
    list.selectFsNode(list.elements[3], { range: true });

    expect(list.cursorId).toBe("4");
    expect(list.selectionAnchorId).toBe("2");
  });

  it("selectFsNode keeps a pending focus request from moveCursor", () => {
    // The arrow-key handlers pair moveCursor() with selectFsNode(); the
    // selection re-anchor must not cancel the focus request, or the cursor
    // row never receives DOM focus and Enter re-activates a stale button.
    const list = makeSelectList(["1", "2", "3"]);

    list.moveCursor(1);
    list.selectFsNode(list.elements[0]);

    expect(list.cursorFocusPending).toBe(true);
  });

  it("setCursor can request focus or clear the cursor", () => {
    const list = makeSelectList(["1", "2"]);

    list.setCursor(list.elements[1], { focus: true });
    expect(list.cursorFocusPending).toBe(true);

    list.setCursor();
    expect(list.cursorId).toBeNull();
    expect(list.cursorFocusPending).toBe(false);
  });

  it("clearSelection also clears the cursor", () => {
    const list = makeSelectList(["1", "2"]);
    list.selectFsNode(list.elements[0]);

    list.clearSelection();

    expect(list.cursorId).toBeNull();
    expect(list.cursorFocusPending).toBe(false);
  });

  it("resets the cursor when a new directory loads", async () => {
    vi.spyOn(m, "request").mockResolvedValue(loadPage([makeChild("9", "new.txt")]));
    const list = makeSelectList(["1", "2"]);
    list.selectFsNode(list.elements[0]);

    await list.load("/api/v1/fs-node/", { path: "/folder" });

    expect(list.cursorId).toBeNull();
  });
});
