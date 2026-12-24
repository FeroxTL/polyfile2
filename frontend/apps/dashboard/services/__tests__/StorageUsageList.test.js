import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { Quota } from "../Quota";
import { StorageUsageListService } from "../StorageUsageList";

const FILE_A = "11111111-1111-1111-1111-111111111111";
const FILE_B = "22222222-2222-2222-2222-222222222222";
const FILE_C = "33333333-3333-3333-3333-333333333333";

/** HTTP code for a rejected cursor (mirrors ``StorageUsageList``). */
const HTTP_BAD_REQUEST = 400;

const createService = () => new StorageUsageListService();

const pagePayload = (results, nextCursor = null) => ({
  total: { bytes: results.reduce((sum, item) => sum + item.size, 0), files: results.length },
  by_type: [],
  by_state: [],
  results,
  next_cursor: nextCursor,
});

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
      params: { sort: "size", order: "desc" },
    });
    expect(service.results).toHaveLength(2);
    expect(service.results.map((item) => item.name)).toEqual(["a.png", "b.txt"]);
    expect(service.totals).toEqual({ bytes: 300, files: 2 });
    expect(service.byState.map((bucket) => bucket.state))
      .toEqual(["active", "trash", "pending_purge"]);
    expect(service.nextCursor).toBe("cursor1");
    expect(service.isLoading).toBe(false);
    expect(service.error).toBeNull();
  });

  it("resets stale results, cursor and selection on a fresh load", async () => {
    vi.spyOn(m, "request").mockResolvedValue(pagePayload([]));
    const service = createService();
    service.results = [{ id: FILE_B }];
    service.nextCursor = "cursor1";
    service.selected.add(FILE_A);

    await service.load();

    expect(service.results).toEqual([]);
    expect(service.nextCursor).toBeNull();
    expect(service.selected.size).toBe(0);
  });

  it("stores the error when the request fails", async () => {
    const error = { code: 500 };
    vi.spyOn(m, "request").mockRejectedValue(error);
    const service = createService();

    await service.load();

    expect(service.error).toBe(error);
    expect(service.isLoading).toBe(false);
  });
});

describe("StorageUsageListService.loadMore()", () => {
  it("appends the next page and updates the cursor", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue(
      pagePayload([{ id: FILE_B, name: "b.txt", type: "file", size: 100 }]),
    );
    const service = createService();
    service.results = [{ id: FILE_A, name: "a.png", type: "file", size: 200 }];
    service.nextCursor = "cursor1";

    await service.loadMore();

    expect(request).toHaveBeenCalledWith("/api/v1/storage-usage/", {
      method: "GET",
      params: { sort: "size", order: "desc", cursor: "cursor1" },
    });
    expect(service.results.map((item) => item.id)).toEqual([FILE_A, FILE_B]);
    expect(service.nextCursor).toBeNull();
    expect(service.isLoadingMore).toBe(false);
  });

  it("does nothing when there is no cursor", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue(pagePayload([]));
    const service = createService();

    await service.loadMore();

    expect(request).not.toHaveBeenCalled();
  });

  it("deduplicates results by id", async () => {
    vi.spyOn(m, "request").mockResolvedValue(
      pagePayload([{ id: FILE_A, name: "a.png", type: "file", size: 200 }]),
    );
    const service = createService();
    service.results = [{ id: FILE_A, name: "a.png", type: "file", size: 200 }];
    service.nextCursor = "cursor1";

    await service.loadMore();

    expect(service.results).toHaveLength(1);
  });

  it("restarts from the first page when the cursor is rejected", async () => {
    const request = vi.spyOn(m, "request")
      // A stale cursor is answered with 400; the restart must not carry it.
      .mockRejectedValueOnce({ code: HTTP_BAD_REQUEST })
      .mockResolvedValueOnce(pagePayload([]));
    const service = createService();
    service.results = [{ id: FILE_A }];
    service.nextCursor = "cursor1";

    await service.loadMore();

    expect(request).toHaveBeenNthCalledWith(2, "/api/v1/storage-usage/", {
      method: "GET",
      params: { sort: "size", order: "desc" },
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
      params: { sort: "size", order: "desc" },
    });

    service.toggleGroup("images");
    await service.load();
    expect(request).toHaveBeenLastCalledWith("/api/v1/storage-usage/", {
      method: "GET",
      params: { sort: "size", order: "desc", group: "images" },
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

describe("StorageUsageListService selection and reload()", () => {
  it("plain click replaces the selection and anchors it", () => {
    const service = createService();
    service.results = [
      { id: FILE_A, name: "a.png" },
      { id: FILE_B, name: "b.txt" },
      { id: FILE_C, name: "c.bin" },
    ];

    service.selectEntry(FILE_A);
    expect(service.getSelectedEntries()).toEqual([service.results[0]]);

    // A second plain click replaces, not appends.
    service.selectEntry(FILE_B);
    expect(service.getSelectedEntries()).toEqual([service.results[1]]);
    expect(service.anchorId).toBe(FILE_B);

    service.clearSelected();
    expect(service.selected.size).toBe(0);
    expect(service.anchorId).toBeNull();
  });

  it("additive click toggles a row and keeps the rest", () => {
    const service = createService();
    service.results = [
      { id: FILE_A, name: "a.png" },
      { id: FILE_B, name: "b.txt" },
    ];

    service.selectEntry(FILE_A);
    service.selectEntry(FILE_B, { additive: true });
    expect(service.getSelectedEntries()).toHaveLength(2);

    // Toggling the same row again removes it from the selection.
    service.selectEntry(FILE_B, { additive: true });
    expect(service.getSelectedEntries()).toEqual([service.results[0]]);
  });

  it("shift click selects the contiguous block from the anchor", () => {
    const service = createService();
    service.results = [
      { id: FILE_A, name: "a.png" },
      { id: FILE_B, name: "b.txt" },
      { id: FILE_C, name: "c.bin" },
    ];

    service.selectEntry(FILE_A);
    service.selectEntry(FILE_C, { range: true });
    expect(service.getSelectedEntries()).toEqual(service.results);

    // Shift without an anchor behaves like a plain click.
    service.clearSelected();
    service.selectEntry(FILE_B, { range: true });
    expect(service.getSelectedEntries()).toEqual([service.results[1]]);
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