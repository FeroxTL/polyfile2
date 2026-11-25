import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { FavoriteListService } from "../FavoriteList";

const NODE_A = { id: "11111111-1111-1111-1111-111111111111", name: "a.txt", type: "file" };
const NODE_B = { id: "22222222-2222-2222-2222-222222222222", name: "b", type: "directory" };

const FAVORITE_A = { id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", fs_node: NODE_A, created_at: "2026-01-01T00:00:00Z" };
const FAVORITE_B = { id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", fs_node: NODE_B, created_at: "2026-01-02T00:00:00Z" };

const createService = () => new FavoriteListService();

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("FavoriteListService.load()", () => {
  it("loads favorites from the API", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({
      favorites: [FAVORITE_A, FAVORITE_B],
    });
    const service = createService();

    const result = await service.load();

    expect(request).toHaveBeenCalledWith("/api/v1/favorites/", { method: "GET" });
    expect(result).toEqual([FAVORITE_A, FAVORITE_B]);
    expect(service.items).toEqual([FAVORITE_A, FAVORITE_B]);
    expect(service.isLoaded).toBe(true);
    expect(service.isLoading).toBe(false);
    expect(service.error).toBeNull();
  });

  it("normalizes a missing favorites array", async () => {
    vi.spyOn(m, "request").mockResolvedValue({});
    const service = createService();

    await service.load();

    expect(service.items).toEqual([]);
    expect(service.isLoaded).toBe(true);
  });

  it("stores the error and rethrows on failure", async () => {
    const error = new Error("boom");
    vi.spyOn(m, "request").mockRejectedValue(error);
    const service = createService();

    await expect(service.load()).rejects.toThrow("boom");

    expect(service.error).toBe(error);
    expect(service.isLoading).toBe(false);
  });
});

describe("FavoriteListService.has()", () => {
  it("returns true only for favorited node ids", () => {
    const service = createService();
    service.items = [FAVORITE_A];

    expect(service.has(NODE_A.id)).toBe(true);
    expect(service.has(NODE_B.id)).toBe(false);
  });
});

describe("FavoriteListService.toggle()", () => {
  it("adds a favorite and prepends it to the list", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({
      favorited: true,
      favorite: FAVORITE_B,
    });
    const service = createService();
    service.items = [FAVORITE_A];

    const data = await service.toggle(NODE_B);

    expect(request).toHaveBeenCalledWith("/api/v1/favorites/toggle/", {
      method: "POST",
      body: { node_id: NODE_B.id },
    });
    expect(data.favorited).toBe(true);
    expect(service.items).toEqual([FAVORITE_B, FAVORITE_A]);
  });

  it("removes a favorite from the list", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({
      favorited: false,
      favorite: null,
    });
    const service = createService();
    service.items = [FAVORITE_A, FAVORITE_B];

    const data = await service.toggle(NODE_A);

    expect(request).toHaveBeenCalledWith("/api/v1/favorites/toggle/", {
      method: "POST",
      body: { node_id: NODE_A.id },
    });
    expect(data.favorited).toBe(false);
    expect(service.items).toEqual([FAVORITE_B]);
  });

  it("replaces the local entry when toggling an already favorited node", async () => {
    const refreshed = { ...FAVORITE_A, created_at: "2026-01-03T00:00:00Z" };
    vi.spyOn(m, "request").mockResolvedValue({
      favorited: true,
      favorite: refreshed,
    });
    const service = createService();
    service.items = [FAVORITE_B, FAVORITE_A];

    await service.toggle(NODE_A);

    expect(service.items).toEqual([refreshed, FAVORITE_B]);
  });

  it("removes a stale favorite when the node is gone", async () => {
    const error = new Error("Not found");
    error.code = 404;
    vi.spyOn(m, "request").mockRejectedValue(error);
    const service = createService();
    service.items = [FAVORITE_A];

    const data = await service.toggle(NODE_A);

    expect(data).toBeNull();
    expect(service.items).toEqual([]);
  });

  it("returns null for unexpected errors", async () => {
    vi.spyOn(m, "request").mockRejectedValue(new Error("boom"));
    const service = createService();
    service.items = [FAVORITE_A];

    const data = await service.toggle(NODE_A);

    expect(data).toBeNull();
    expect(service.items).toEqual([FAVORITE_A]);
  });
});

describe("FavoriteListService.refreshIfLoaded()", () => {
  it("reloads when already loaded", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({ favorites: [FAVORITE_A] });
    const service = createService();
    service.isLoaded = true;

    await service.refreshIfLoaded();

    expect(request).toHaveBeenCalledTimes(1);
  });

  it("skips the request before the first load", () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({ favorites: [] });
    const service = createService();

    const result = service.refreshIfLoaded();

    expect(result).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });
});
