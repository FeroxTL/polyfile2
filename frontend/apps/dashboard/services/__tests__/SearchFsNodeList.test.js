// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { SearchFsNodeListService } from "../SearchFsNodeList";
import {
  MIME_GROUPS,
  MODIFIED_PRESETS,
  NODE_TYPES,
  SORT_FIELDS,
  SORT_ORDERS,
} from "../../constants/search";

const createService = () => new SearchFsNodeListService();

describe("SearchFsNodeListService.buildParams()", () => {
  it("includes the query, limit, default sort and order", () => {
    const service = createService();
    service.query = "report";

    const params = service.buildParams();

    expect(params).toEqual({
      q: "report",
      limit: 50,
      sort: SORT_FIELDS.NAME,
      order: SORT_ORDERS.ASC,
    });
  });

  it("includes node type and MIME group filters", () => {
    const service = createService();
    service.query = "budget";
    service.nodeType = NODE_TYPES.FILE;
    service.mimeGroup = MIME_GROUPS.SPREADSHEETS;

    const params = service.buildParams();

    expect(params.type).toBe(NODE_TYPES.FILE);
    expect(params.mime_group).toBe(MIME_GROUPS.SPREADSHEETS);
  });

  it("includes modified presets", () => {
    const service = createService();
    service.query = "budget";
    service.modifiedPreset = MODIFIED_PRESETS.LAST_7_DAYS;

    const params = service.buildParams();

    expect(params.modified).toBe(MODIFIED_PRESETS.LAST_7_DAYS);
  });

  it("includes custom date range values for the custom preset", () => {
    const service = createService();
    service.query = "budget";
    service.modifiedPreset = MODIFIED_PRESETS.CUSTOM;
    service.modifiedAfter = "2026-01-01";
    service.modifiedBefore = "2026-01-31";

    const params = service.buildParams();

    expect(params.modified).toBe(MODIFIED_PRESETS.CUSTOM);
    expect(params.modified_after).toBe("2026-01-01");
    expect(params.modified_before).toBe("2026-01-31");
  });

  it("omits custom dates when the preset is not custom", () => {
    const service = createService();
    service.modifiedPreset = MODIFIED_PRESETS.TODAY;
    service.modifiedAfter = "2026-01-01";

    const params = service.buildParams();

    expect(params.modified_after).toBeUndefined();
  });

  it("passes the cursor through extra params", () => {
    const service = createService();

    const params = service.buildParams({ cursor: "abc123" });

    expect(params.cursor).toBe("abc123");
  });
});

describe("SearchFsNodeListService.setTypeFilter()", () => {
  it("sets node type and clears MIME group for files", async () => {
    const service = createService();
    vi.spyOn(service, "search").mockResolvedValue();

    await service.setTypeFilter(NODE_TYPES.FILE);

    expect(service.nodeType).toBe(NODE_TYPES.FILE);
    expect(service.mimeGroup).toBeNull();
    expect(service.search).toHaveBeenCalled();
  });

  it("sets node type and clears MIME group for directories", async () => {
    const service = createService();
    vi.spyOn(service, "search").mockResolvedValue();

    await service.setTypeFilter(NODE_TYPES.DIRECTORY);

    expect(service.nodeType).toBe(NODE_TYPES.DIRECTORY);
    expect(service.mimeGroup).toBeNull();
  });

  it("sets MIME group and forces node type to file", async () => {
    const service = createService();
    service.nodeType = NODE_TYPES.DIRECTORY;
    vi.spyOn(service, "search").mockResolvedValue();

    await service.setTypeFilter(MIME_GROUPS.IMAGES);

    expect(service.nodeType).toBe(NODE_TYPES.FILE);
    expect(service.mimeGroup).toBe(MIME_GROUPS.IMAGES);
  });

  it("clears both filters when called with null", async () => {
    const service = createService();
    service.nodeType = NODE_TYPES.FILE;
    service.mimeGroup = MIME_GROUPS.IMAGES;
    vi.spyOn(service, "search").mockResolvedValue();

    await service.setTypeFilter(null);

    expect(service.nodeType).toBeNull();
    expect(service.mimeGroup).toBeNull();
  });
});

describe("SearchFsNodeListService.search()", () => {
  beforeEach(() => {
    vi.spyOn(window.history, "replaceState").mockImplementation(vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not fire a request when the query is empty and clears stale results", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({ results: [] });
    const service = createService();
    service.results = [{ id: "1", name: "stale.txt", type: "file" }];
    service.nextCursor = "cursor1";

    await service.search();

    expect(request).not.toHaveBeenCalled();
    expect(service.isLoading).toBe(false);
    expect(service.results).toEqual([]);
    expect(service.nextCursor).toBeNull();
  });

  it("fetches results and stores them", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({
      results: [{ id: "1", name: "report.txt", type: "file" }],
      next_cursor: "cursor1",
    });
    const service = createService();
    service.query = "report";

    await service.search();

    expect(request).toHaveBeenCalledWith("/api/v1/fs-node/search/", {
      method: "GET",
      params: expect.objectContaining({ q: "report" }),
      config: expect.any(Function),
    });
    expect(service.results).toHaveLength(1);
    expect(service.results[0].name).toBe("report.txt");
    expect(service.nextCursor).toBe("cursor1");
    expect(service.isLoading).toBe(false);
  });

  it("aborts a previous request before starting a new one", async () => {
    const abort = vi.fn();
    // Mithril request always answers with a promise; apiRequest wraps rejections,
    // so the mock must stay a real thenable.
    vi.spyOn(m, "request").mockResolvedValue({ results: [] });
    const service = createService();
    service.query = "report";
    service.xhr = { abort };

    await service.search();

    expect(abort).toHaveBeenCalled();
  });
});

describe("SearchFsNodeListService.loadMore()", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("appends fresh results and updates the cursor", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({
      results: [{ id: "2", name: "notes.txt", type: "file" }],
      next_cursor: null,
    });
    const service = createService();
    service.query = "report";
    service.results = [{ id: "1", name: "report.txt", type: "file" }];
    service.nextCursor = "cursor1";

    await service.loadMore();

    expect(request).toHaveBeenCalledWith("/api/v1/fs-node/search/", {
      method: "GET",
      params: expect.objectContaining({ cursor: "cursor1" }),
      config: expect.any(Function),
    });
    expect(service.results).toHaveLength(2);
    expect(service.nextCursor).toBeNull();
    expect(service.isLoadingMore).toBe(false);
  });

  it("does nothing when there is no cursor", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({ results: [] });
    const service = createService();

    await service.loadMore();

    expect(request).not.toHaveBeenCalled();
  });

  it("deduplicates results by id", async () => {
    vi.spyOn(m, "request").mockResolvedValue({
      results: [{ id: "1", name: "report.txt", type: "file" }],
      next_cursor: null,
    });
    const service = createService();
    service.query = "report";
    service.results = [{ id: "1", name: "report.txt", type: "file" }];
    service.nextCursor = "cursor1";

    await service.loadMore();

    expect(service.results).toHaveLength(1);
  });
});

describe("SearchFsNodeListService.clearFilters()", () => {
  it("resets all filters and searches again", async () => {
    const service = createService();
    service.nodeType = NODE_TYPES.FILE;
    service.mimeGroup = MIME_GROUPS.IMAGES;
    service.modifiedPreset = MODIFIED_PRESETS.TODAY;
    service.modifiedAfter = "2026-01-01";
    vi.spyOn(service, "search").mockResolvedValue();

    await service.clearFilters();

    expect(service.nodeType).toBeNull();
    expect(service.mimeGroup).toBeNull();
    expect(service.modifiedPreset).toBeNull();
    expect(service.modifiedAfter).toBeNull();
    expect(service.search).toHaveBeenCalled();
  });
});
