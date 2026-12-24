import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { API_V1_STORAGE_USAGE } from "../../constants/endpoints";
import { Quota } from "../Quota";
import { StorageUsageListService } from "../StorageUsageList";
import { StorageFsNode } from "../../models/StorageFsNode";

const FILE_A = "11111111-1111-1111-1111-111111111111";
const FILE_B = "22222222-2222-2222-2222-222222222222";
const FILE_C = "33333333-3333-3333-3333-333333333333";

/** HTTP code for a rejected cursor (mirrors ``StorageUsageList``). */
const HTTP_BAD_REQUEST = 400;

const createService = () => new StorageUsageListService();

const file = (id, name, extra = {}) => new StorageFsNode({ id, name, type: "file", ...extra });

const pagePayload = (results, nextCursor = null) => ({
  total: { bytes: results.reduce((sum, item) => sum + item.size, 0), files: results.length },
  by_type: [],
  by_state: [],
  results,
  next_cursor: nextCursor,
});

// ``buildParams`` adds the base pagination params on every request.
const baseParams = { sort: "size", order: "desc", limit: 200 };

beforeEach(() => {
  Quota.reset();
});

afterEach(() => {
  Quota.reset();
  vi.restoreAllMocks();
});

describe("StorageUsageListService.load()", () => {
  it("loads a page and stores the aggregates", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({
      total: { bytes: 300, files: 2 },
      by_type: [{ group: "images", label: "Images", bytes: 300, files: 2 }],
      by_state: [
        { state: "active", label: "Active", bytes: 200, files: 1 },
        { state: "trash", label: "Trash", bytes: 100, files: 1 },
        { state: "pending_purge", label: "Pending purge", bytes: 0, files: 0 },
      ],
      results: [
        { id: FILE_A, name: "a.png", type: "file", size: 200 },
        { id: FILE_B, name: "b.txt", type: "file", size: 100 },
      ],
      next_cursor: "cursor1",
    });
    const service = createService();

    await service.load();

    expect(request).toHaveBeenCalledWith("/api/v1/storage-usage/", {
      method: "GET",
      params: baseParams,
      config: expect.any(Function),
    });
    expect(service.elements).toHaveLength(2);
    expect(service.elements.map((item) => item.name)).toEqual(["a.png", "b.txt"]);
    expect(service.elements[0]).toBeInstanceOf(StorageFsNode);
    expect(service.elements[0].state).toBe("active");
    expect(service.totals).toEqual({ bytes: 300, files: 2 });
    expect(service.byState.map((bucket) => bucket.state))
      .toEqual(["active", "trash", "pending_purge"]);
    expect(service.nextCursor).toBe("cursor1");
    expect(service.is_loading).toBe(false);
    expect(service.error).toBeNull();
  });

  it("resets stale elements, cursor and selection on a fresh load", async () => {
    vi.spyOn(m, "request").mockResolvedValue(pagePayload([]));
    const service = createService();
    service.elements = [file(FILE_B, "b.txt")];
    service.selectFsNode(service.elements[0]);
    service.nextCursor = "cursor1";

    await service.load();

    expect(service.elements).toEqual([]);
    expect(service.nextCursor).toBeNull();
    expect(service.getSelected()).toEqual([]);
  });

  it("stores the error when the request fails", async () => {
    const error = { code: 500 };
    vi.spyOn(m, "request").mockRejectedValue(error);
    const service = createService();

    await service.load();

    expect(service.error).toBe(error);
    expect(service.is_loading).toBe(false);
  });
});

describe("StorageUsageListService.loadMore()", () => {
  it("appends the next page and updates the cursor", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue(
      pagePayload([{ id: FILE_B, name: "b.txt", type: "file", size: 100 }]),
    );
    const service = createService();
    service.url = API_V1_STORAGE_USAGE;
    service.elements = [file(FILE_A, "a.png", { size: 200 })];
    service.nextCursor = "cursor1";

    await service.loadMore();

    expect(request).toHaveBeenCalledWith("/api/v1/storage-usage/", {
      method: "GET",
      params: { ...baseParams, cursor: "cursor1" },
      config: expect.any(Function),
    });
    expect(service.elements.map((item) => item.id)).toEqual([FILE_A, FILE_B]);
    expect(service.nextCursor).toBeNull();
    expect(service.isLoadingMore).toBe(false);
  });

  it("does nothing when there is no cursor", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue(pagePayload([]));
    const service = createService();
    service.url = API_V1_STORAGE_USAGE;

    await service.loadMore();

    expect(request).not.toHaveBeenCalled();
  });

  it("deduplicates results by id", async () => {
    vi.spyOn(m, "request").mockResolvedValue(
      pagePayload([{ id: FILE_A, name: "a.png", type: "file", size: 200 }]),
    );
    const service = createService();
    service.url = API_V1_STORAGE_USAGE;
    service.elements = [file(FILE_A, "a.png", { size: 200 })];
    service.nextCursor = "cursor1";

    await service.loadMore();

    expect(service.elements).toHaveLength(1);
  });

  it("restarts from the first page when the cursor is rejected", async () => {
    const request = vi.spyOn(m, "request")
      // A stale cursor is answered with 400; the restart must not carry it.
      .mockRejectedValueOnce({ code: HTTP_BAD_REQUEST })
      .mockResolvedValueOnce(pagePayload([]));
    const service = createService();
    service.url = API_V1_STORAGE_USAGE;
    service.elements = [file(FILE_A, "a.png")];
    service.nextCursor = "cursor1";

    await service.loadMore();

    expect(request).toHaveBeenNthCalledWith(2, "/api/v1/storage-usage/", {
      method: "GET",
      params: baseParams,
      config: expect.any(Function),
    });
    expect(service.nextCursor).toBeNull();
    expect(service.loadMoreError).toBeNull();
  });
});

describe("StorageUsageListService group filter", () => {
  it("sends the active group and omits it otherwise", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue(pagePayload([]));
    const service = createService();

    await service.load();
    expect(request).toHaveBeenCalledWith("/api/v1/storage-usage/", {
      method: "GET",
      params: baseParams,
      config: expect.any(Function),
    });

    service.toggleGroup("images");
    await service.load();
    expect(request).toHaveBeenLastCalledWith("/api/v1/storage-usage/", {
      method: "GET",
      params: { ...baseParams, group: "images" },
      config: expect.any(Function),
    });
  });

  it("toggles the group on and off", () => {
    const service = createService();

    service.toggleGroup("images");
    expect(service.group).toBe("images");

    // Clicking the active segment again toggles the filter off.
    service.toggleGroup("images");
    expect(service.group).toBeNull();
  });

  it("keeps the group across a reload after a mutation", async () => {
    vi.spyOn(m, "request").mockResolvedValue(pagePayload([]));
    const service = createService();
    service.toggleGroup("images");

    await service.reload();

    expect(service.group).toBe("images");
  });
});

describe("StorageUsageListService.deletePermanent()", () => {
  it("routes trashed files through the trash endpoint", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({});
    const service = createService();

    await service.deletePermanent(file(FILE_B, "b.txt", { state: "trash" }));

    expect(request).toHaveBeenCalledWith(`/api/v1/trash/${FILE_B}/`, { method: "DELETE" });
  });

  it("routes active files through the node endpoint with the permanent flag", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({});
    const service = createService();

    await service.deletePermanent(file(FILE_A, "a.png"));

    expect(request).toHaveBeenCalledWith(`/api/v1/fs-node/${FILE_A}/`, {
      method: "DELETE",
      params: { permanent: "true" },
    });
  });
});

describe("StorageUsageListService selection and reload()", () => {
  it("plain click replaces the selection and anchors it", () => {
    const service = createService();
    service.elements = [
      file(FILE_A, "a.png"),
      file(FILE_B, "b.txt"),
      file(FILE_C, "c.bin"),
    ];

    service.selectFsNode(service.elements[0]);
    expect(service.getSelected()).toEqual([service.elements[0]]);

    // A second plain click replaces, not appends.
    service.selectFsNode(service.elements[1]);
    expect(service.getSelected()).toEqual([service.elements[1]]);
    expect(service.selectionAnchorId).toBe(FILE_B);

    service.clearSelection();
    expect(service.getSelected()).toEqual([]);
    expect(service.selectionAnchorId).toBeNull();
  });

  it("additive click toggles a row and keeps the rest", () => {
    const service = createService();
    service.elements = [file(FILE_A, "a.png"), file(FILE_B, "b.txt")];

    service.selectFsNode(service.elements[0]);
    service.selectFsNode(service.elements[1], { additive: true });
    expect(service.getSelected()).toHaveLength(2);

    // Toggling the same row again removes it from the selection.
    service.selectFsNode(service.elements[1], { additive: true });
    expect(service.getSelected()).toEqual([service.elements[0]]);
  });

  it("shift click selects the contiguous block from the anchor", () => {
    const service = createService();
    service.elements = [
      file(FILE_A, "a.png"),
      file(FILE_B, "b.txt"),
      file(FILE_C, "c.bin"),
    ];

    service.selectFsNode(service.elements[0]);
    service.selectFsNode(service.elements[2], { range: true });
    expect(service.getSelected()).toEqual(service.elements);

    // Shift without an anchor behaves like a plain click.
    service.clearSelection();
    service.selectFsNode(service.elements[1], { range: true });
    expect(service.getSelected()).toEqual([service.elements[1]]);
  });

  it("reloads the page and refreshes a loaded quota", async () => {
    vi.spyOn(m, "request").mockResolvedValue(pagePayload([]));
    const service = createService();
    Quota.data = { enabled: true, limits: [] };
    Quota.loadedAt = Date.now();
    const refreshSpy = vi.spyOn(Quota, "refresh").mockResolvedValue(Quota.data);

    await service.reload();

    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });

  it("skips the quota refresh when no payload is loaded", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue(pagePayload([]));
    const service = createService();

    await service.reload();

    // Only the listing request goes out.
    expect(request).toHaveBeenCalledTimes(1);
  });
});
