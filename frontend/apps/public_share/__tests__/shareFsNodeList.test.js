import { afterEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { ShareFsNodeListService } from "../services/shareFsNodeList";

const page = (children, nextCursor = null) => ({
  current: { id: "root", parent_id: null, name: "shared", type: "directory" },
  ancestors: [],
  children,
  next_cursor: nextCursor,
});

const child = (id, name) => ({
  id,
  parent_id: "root",
  name,
  type: "file",
});

const requestParams = (spy, index) => spy.mock.calls[index][1].params;

describe("ShareFsNodeListService", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses the same pagination and sorting contract as the dashboard", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue(page([]));
    const list = new ShareFsNodeListService();

    await list.load("/api/shares/detail/token/", {});

    expect(requestParams(request, 0)).toEqual({
      limit: 200,
      sort: "name",
      order: "asc",
    });
  });

  it("keeps the server order instead of re-sorting the page", async () => {
    vi.spyOn(m, "request").mockResolvedValue(page([child("1", "b.txt"), child("2", "a.txt")]));
    const list = new ShareFsNodeListService();

    await list.load("/api/shares/detail/token/", {});

    expect(list.elements.map((node) => node.name)).toEqual(["b.txt", "a.txt"]);
  });

  it("follows the next cursor", async () => {
    vi.spyOn(m, "request")
      .mockResolvedValueOnce(page([child("1", "a.txt")], "cursor-1"))
      .mockResolvedValueOnce(page([child("2", "b.txt")]));
    const list = new ShareFsNodeListService();
    await list.load("/api/shares/detail/token/", {});

    await list.loadMore();

    expect(list.elements.map((node) => node.name)).toEqual(["a.txt", "b.txt"]);
    expect(list.hasMore).toBe(false);
  });

  it("sends the new sort on setSort", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue(page([]));
    const list = new ShareFsNodeListService();
    await list.load("/api/shares/detail/token/", {});

    await list.setSort("modified_at", "desc");

    expect(requestParams(request, 1)).toEqual({
      limit: 200,
      sort: "modified_at",
      order: "desc",
    });
  });
});
