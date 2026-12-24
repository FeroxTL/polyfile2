import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { Quota } from "../Quota";
import { TrashListService } from "../TrashList";
import { TrashFsNode } from "../../models/TrashFsNode";

const ENTRY_A = "11111111-1111-1111-1111-111111111111";
const ENTRY_B = "22222222-2222-2222-2222-222222222222";

const createService = () => new TrashListService();

const entry = (id, name, type = "file") => new TrashFsNode({ id, name, type });

beforeEach(() => {
  Quota.reset();
});

afterEach(() => {
  Quota.reset();
  vi.restoreAllMocks();
});

describe("TrashListService.load()", () => {
  it("loads entries into elements and resets the selection", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({
      entries: [{ id: ENTRY_A, name: "a.txt", type: "file", trashed_at: "2026-01-01T00:00:00Z" }],
    });
    const service = createService();
    service.elements = [entry(ENTRY_B, "b")];
    service.selectFsNode(service.elements[0]);

    await service.load();

    expect(request).toHaveBeenCalledWith("/api/v1/trash/", {
      method: "GET",
      config: expect.any(Function),
    });
    expect(service.elements).toHaveLength(1);
    expect(service.elements[0]).toBeInstanceOf(TrashFsNode);
    expect(service.elements[0].trashed_at).toBe("2026-01-01T00:00:00Z");
    expect(service.getSelected()).toEqual([]);
    expect(service.is_loading).toBe(false);
  });

  it("stores the error without rejecting on failure", async () => {
    const error = new Error("boom");
    vi.spyOn(m, "request").mockRejectedValue(error);
    const service = createService();

    await service.load();

    expect(service.error).toBe(error);
    expect(service.is_loading).toBe(false);
  });
});

describe("TrashListService selection (FsNodeList contract)", () => {
  it("plain click replaces the selection and anchors it", () => {
    const service = createService();
    service.elements = [entry(ENTRY_A, "a.txt"), entry(ENTRY_B, "b", "directory")];

    service.selectFsNode(service.elements[0]);
    expect(service.getSelected()).toEqual([service.elements[0]]);

    // A second plain click replaces, not appends.
    service.selectFsNode(service.elements[1]);
    expect(service.getSelected()).toEqual([service.elements[1]]);
    expect(service.selectionAnchorId).toBe(ENTRY_B);

    service.clearSelection();
    expect(service.getSelected()).toEqual([]);
    expect(service.selectionAnchorId).toBeNull();
  });

  it("additive and shift clicks extend the selection like the Files page", () => {
    const service = createService();
    service.elements = [
      entry(ENTRY_A, "a.txt"),
      entry(ENTRY_B, "b", "directory"),
      entry("33333333-3333-3333-3333-333333333333", "c"),
    ];

    service.selectFsNode(service.elements[0]);
    service.selectFsNode(service.elements[1], { additive: true });
    expect(service.getSelected()).toHaveLength(2);

    service.clearSelection();
    service.selectFsNode(service.elements[0]);
    service.selectFsNode(service.elements[2], { range: true });
    expect(service.getSelected()).toEqual(service.elements);
  });
});

describe("TrashListService.restore()", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("posts on_conflict and drops the entry on success", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({
      node: { id: ENTRY_A },
      restored_entries: [],
      notices: [],
    });
    const service = createService();
    service.elements = [entry(ENTRY_A, "a.txt")];
    service.selectFsNode(service.elements[0]);

    const data = await service.restore(ENTRY_A, "rename");

    expect(request).toHaveBeenCalledWith(`/api/v1/trash/${ENTRY_A}/restore`, {
      method: "POST",
      body: { on_conflict: "rename" },
    });
    expect(data.notices).toEqual([]);
    expect(service.elements).toEqual([]);
    expect(service.getSelected()).toEqual([]);
  });

  it("keeps the entry when restore conflicts", async () => {
    const error = new Error("conflict");
    error.response = { error_id: "FsNodeExistsError" };
    vi.spyOn(m, "request").mockRejectedValue(error);
    const service = createService();
    service.elements = [entry(ENTRY_A, "a.txt")];

    await expect(service.restore(ENTRY_A)).rejects.toThrow("conflict");

    expect(service.elements).toHaveLength(1);
  });
});

describe("TrashListService.deletePermanent() and empty()", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("deletes one entry and drops it from the list", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({ job_id: "job" });
    const service = createService();
    const entryB = entry(ENTRY_B, "b", "directory");
    service.elements = [entry(ENTRY_A, "a.txt"), entryB];

    await service.deletePermanent(ENTRY_A);

    expect(request).toHaveBeenCalledWith(`/api/v1/trash/${ENTRY_A}/`, { method: "DELETE" });
    expect(service.elements).toEqual([entryB]);
  });

  it("empties the whole trash", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({ job_ids: ["job"] });
    const service = createService();
    service.elements = [entry(ENTRY_A, "a.txt")];
    service.selectFsNode(service.elements[0]);

    await service.empty();

    expect(request).toHaveBeenCalledWith("/api/v1/trash/empty", { method: "POST" });
    expect(service.elements).toEqual([]);
    expect(service.getSelected()).toEqual([]);
  });
});

describe("TrashListService quota refresh", () => {
  const seedQuota = () => {
    Quota.data = { enabled: true, limits: [] };
    Quota.loadedAt = Date.now();
  };

  it("refreshes the quota after restore", async () => {
    vi.spyOn(m, "request").mockResolvedValue({
      node: { id: ENTRY_A },
      restored_entries: [],
      notices: [],
    });
    seedQuota();
    const refreshSpy = vi.spyOn(Quota, "refresh").mockResolvedValue(Quota.data);
    const service = createService();
    service.elements = [entry(ENTRY_A, "a.txt")];

    await service.restore(ENTRY_A);
    await Promise.resolve();

    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });

  it("does not refresh the quota after permanent delete", async () => {
    vi.spyOn(m, "request").mockResolvedValue({ job_id: "job" });
    seedQuota();
    const refreshSpy = vi.spyOn(Quota, "refresh").mockResolvedValue(Quota.data);
    const service = createService();
    service.elements = [entry(ENTRY_A, "a.txt")];

    await service.deletePermanent(ENTRY_A);
    await Promise.resolve();

    expect(refreshSpy).not.toHaveBeenCalled();
  });

  it("does not refresh the quota after emptying the trash", async () => {
    vi.spyOn(m, "request").mockResolvedValue({ job_ids: ["job"] });
    seedQuota();
    const refreshSpy = vi.spyOn(Quota, "refresh").mockResolvedValue(Quota.data);
    const service = createService();
    service.elements = [entry(ENTRY_A, "a.txt")];

    await service.empty();
    await Promise.resolve();

    expect(refreshSpy).not.toHaveBeenCalled();
  });
});
