import { afterEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { FsNodeList } from "../FsNodeList";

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
