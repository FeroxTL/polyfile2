import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import {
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
  it("maps usage to Bootstrap colours", () => {
    expect(percentClass(10)).toBe("bg-success");
    expect(percentClass(69.9)).toBe("bg-success");
    expect(percentClass(70)).toBe("bg-warning");
    expect(percentClass(90)).toBe("bg-warning");
    expect(percentClass(90.1)).toBe("bg-danger");
  });

  it("falls back to a neutral colour without a number", () => {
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

    expect(request).toHaveBeenCalledWith({ method: "GET", url: "/api/v1/quota/" });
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
