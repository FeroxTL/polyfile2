// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import {
  CACHE_TTL_MS,
  Quota,
  QuotaService,
  formatPercent,
  percentClass,
  primaryLimit,
  refreshQuotaIfLoaded,
} from "../Quota";

const PAYLOAD = {
  enabled: true,
  source: "group:premium",
  used_bytes: 500,
  limit_bytes: 1000,
  used_nodes: 3,
  limit_nodes: 10,
  limits: [
    { key: "bytes", label: "Storage", used: 500, limit: 1000, unit: "bytes", remaining: 500, percent: 50 },
    { key: "nodes", label: "Items", used: 3, limit: 10, unit: "count", remaining: 7, percent: 30 },
    {
      key: "active_shares",
      label: "Public links",
      used: 2,
      limit: 5,
      unit: "count",
      remaining: 3,
      percent: 40,
    },
    {
      key: "concurrent_uploads",
      label: "Concurrent uploads",
      used: 0,
      limit: 2,
      unit: "count",
      remaining: 2,
      percent: 0,
    },
    { key: "max_file_size", label: "Max file size", limit: 2048, unit: "bytes", remaining: null, percent: null },
  ],
};

describe("primaryLimit()", () => {
  it("prefers the bytes dimension when it is limited", () => {
    const limits = [
      { key: "nodes", limit: 5, percent: 95 },
      { key: "bytes", limit: 100, percent: 10 },
    ];

    expect(primaryLimit(limits).key).toBe("bytes");
  });

  it("falls back to the limited dimension with the highest usage", () => {
    const limits = [
      { key: "nodes", limit: 5, percent: 20 },
      { key: "active_shares", limit: 5, percent: 80 },
    ];

    expect(primaryLimit(limits).key).toBe("active_shares");
  });

  it("ignores unlimited and non-cumulative dimensions", () => {
    const limits = [
      { key: "nodes", limit: null, percent: null },
      { key: "max_file_size", limit: 100, percent: null },
    ];

    expect(primaryLimit(limits)).toBeNull();
  });

  it("returns null for an empty or missing list", () => {
    expect(primaryLimit([])).toBeNull();
    expect(primaryLimit()).toBeNull();
  });
});

describe("percentClass()", () => {
  it("maps usage to Bootstrap colors", () => {
    expect(percentClass(10)).toBe("bg-success");
    expect(percentClass(69.9)).toBe("bg-success");
    expect(percentClass(70)).toBe("bg-warning");
    expect(percentClass(90)).toBe("bg-warning");
    expect(percentClass(90.1)).toBe("bg-danger");
  });

  it("falls back to a neutral color without a number", () => {
    expect(percentClass(null)).toBe("bg-secondary");
    expect(percentClass()).toBe("bg-secondary");
  });
});

describe("formatPercent()", () => {
  it("renders one decimal", () => {
    expect(formatPercent(50)).toBe("50.0%");
    expect(formatPercent(33.333)).toBe("33.3%");
  });

  it("shows <0.1% for tiny positive usage", () => {
    expect(formatPercent(0.05)).toBe("<0.1%");
    expect(formatPercent(0)).toBe("0.0%");
  });

  it("renders a dash without a number", () => {
    expect(formatPercent(null)).toBe("—");
  });
});

describe("QuotaService", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches the quota payload from /api/v1/quota/", async () => {
    const service = new QuotaService();
    const request = vi.spyOn(m, "request").mockResolvedValue(PAYLOAD);

    const data = await service.load();

    expect(request).toHaveBeenCalledWith("/api/v1/quota/", { method: "GET" });
    expect(data).toEqual(PAYLOAD);
    expect(service.isLoaded).toBe(true);
    expect(service.enabled).toBe(true);
    expect(service.source).toBe("group:premium");
    expect(service.primaryPercent).toBe(50);
    expect(service.maxFileSize).toBe(2048);
  });

  it("serves the cached payload within the TTL", async () => {
    const service = new QuotaService();
    const request = vi.spyOn(m, "request").mockResolvedValue(PAYLOAD);

    await service.load();
    const again = await service.load();

    expect(request).toHaveBeenCalledTimes(1);
    expect(again).toEqual(PAYLOAD);
  });

  it("force-refresh bypasses the cache", async () => {
    const service = new QuotaService();
    const request = vi.spyOn(m, "request").mockResolvedValue(PAYLOAD);

    await service.load();
    await service.refresh();

    expect(request).toHaveBeenCalledTimes(2);
  });

  it("keeps the last known payload when a refresh fails", async () => {
    const service = new QuotaService();
    vi.spyOn(m, "request")
      .mockResolvedValueOnce(PAYLOAD)
      .mockRejectedValueOnce(new Error("boom"));

    await service.load();
    const result = await service.refresh();

    expect(result).toBeNull();
    expect(service.error).toBeTruthy();
    expect(service.data).toEqual(PAYLOAD);
  });

  it("resets to the unloaded state", async () => {
    const service = new QuotaService();
    vi.spyOn(m, "request").mockResolvedValue(PAYLOAD);

    await service.load();
    service.reset();

    expect(service.isLoaded).toBe(false);
    expect(service.enabled).toBe(false);
  });
});

describe("refreshQuotaIfLoaded()", () => {
  beforeEach(() => {
    Quota.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Quota.reset();
  });

  it("does nothing when the quota was never loaded", () => {
    const request = vi.spyOn(m, "request");

    expect(refreshQuotaIfLoaded()).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it("refreshes when a payload is cached", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue(PAYLOAD);

    await Quota.load();
    const promise = refreshQuotaIfLoaded();

    expect(promise).not.toBeNull();
    await promise;
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe("QuotaService auto-refresh", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sets up an interval and a visibility listener", () => {
    const service = new QuotaService();
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval").mockReturnValue(123);
    const addEventListenerSpy = vi.spyOn(document, "addEventListener");

    service.startAutoRefresh();

    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 60000);
    expect(addEventListenerSpy).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    service.stopAutoRefresh();
  });

  it("does not set up a second interval", () => {
    const service = new QuotaService();
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval").mockReturnValue(123);
    service.startAutoRefresh();
    service.startAutoRefresh();
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    service.stopAutoRefresh();
  });

  it("refreshes on interval only when the cache is stale", async () => {
    const service = new QuotaService();
    const request = vi.spyOn(m, "request").mockResolvedValue(PAYLOAD);
    await service.load();

    let intervalCallback = vi.fn();
    vi.spyOn(globalThis, "setInterval").mockImplementation((fn) => {
      intervalCallback = fn;
      return 123;
    });
    service.startAutoRefresh();

    // Cache is still fresh.
    intervalCallback();
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);

    // Age the cache past the TTL.
    service.loadedAt -= CACHE_TTL_MS + 1;
    intervalCallback();
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(2);

    service.stopAutoRefresh();
  });

  it("does not refresh on interval while the tab is hidden", async () => {
    const service = new QuotaService();
    const request = vi.spyOn(m, "request").mockResolvedValue(PAYLOAD);
    await service.load();

    let intervalCallback = vi.fn();
    vi.spyOn(globalThis, "setInterval").mockImplementation((fn) => {
      intervalCallback = fn;
      return 123;
    });
    service.startAutoRefresh();
    service.loadedAt -= CACHE_TTL_MS + 1;

    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    intervalCallback();
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    service.stopAutoRefresh();
  });

  it("refreshes when the tab becomes visible with a stale cache", async () => {
    const service = new QuotaService();
    const request = vi.spyOn(m, "request").mockResolvedValue(PAYLOAD);
    await service.load();

    service.startAutoRefresh();
    service.loadedAt -= CACHE_TTL_MS + 1;

    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(2);

    service.stopAutoRefresh();
  });

  it("does not refresh on visibility change when the cache is fresh", async () => {
    const service = new QuotaService();
    const request = vi.spyOn(m, "request").mockResolvedValue(PAYLOAD);
    await service.load();

    service.startAutoRefresh();

    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);

    service.stopAutoRefresh();
  });

  it("does not refresh automatically when quota was never loaded", async () => {
    const service = new QuotaService();
    const request = vi.spyOn(m, "request").mockResolvedValue(PAYLOAD);

    let intervalCallback = vi.fn();
    vi.spyOn(globalThis, "setInterval").mockImplementation((fn) => {
      intervalCallback = fn;
      return 123;
    });
    service.startAutoRefresh();
    service.loadedAt -= CACHE_TTL_MS + 1;

    intervalCallback();
    await Promise.resolve();
    expect(request).not.toHaveBeenCalled();

    service.stopAutoRefresh();
  });

  it("cleans up the interval and listener on stop", () => {
    const service = new QuotaService();
    vi.spyOn(globalThis, "setInterval").mockReturnValue(123);
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    const removeEventListenerSpy = vi.spyOn(document, "removeEventListener");

    service.startAutoRefresh();
    service.stopAutoRefresh();

    expect(clearIntervalSpy).toHaveBeenCalledWith(123);
    expect(removeEventListenerSpy).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
  });

  it("stops auto-refresh on reset", () => {
    const service = new QuotaService();
    vi.spyOn(globalThis, "setInterval").mockReturnValue(123);
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");

    service.startAutoRefresh();
    service.reset();

    expect(clearIntervalSpy).toHaveBeenCalledWith(123);
  });

});
