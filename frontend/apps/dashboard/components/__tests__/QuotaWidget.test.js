// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { Quota } from "../../services/Quota";
import {
  QuotaIndicator,
  QuotaModal,
  QuotaWidget,
  describeRemaining,
  describeUsage,
} from "../QuotaWidget";

const PAYLOAD = {
  enabled: true,
  source: "group:premium",
  limits: [
    {
      key: "bytes",
      label: "Storage",
      used: 2 * 1024 ** 3,
      limit: 4 * 1024 ** 3,
      unit: "bytes",
      remaining: 2 * 1024 ** 3,
      percent: 50,
    },
    {
      key: "nodes",
      label: "Items",
      used: 10,
      limit: 100,
      unit: "count",
      remaining: 90,
      percent: 10,
    },
    {
      key: "max_file_size",
      label: "Max file size",
      limit: 1024 ** 3,
      unit: "bytes",
      remaining: null,
      percent: null,
    },
  ],
};

let root = null;

const render = (component, attrs = {}) => {
  root = document.createElement("div");
  document.body.appendChild(root);
  m.render(root, m(component, attrs));
  return root;
};

describe("quota row helpers", () => {
  it("describes cumulative usage with human-readable units", () => {
    expect(describeUsage(PAYLOAD.limits[0])).toBe("2.0 GB / 4.0 GB");
    expect(describeUsage(PAYLOAD.limits[1])).toBe("10 / 100");
  });

  it("describes a per-file limit without a used part", () => {
    expect(describeUsage(PAYLOAD.limits[2])).toBe("1.0 GB");
  });

  it("describes unlimited dimensions", () => {
    expect(describeUsage({ key: "bytes", limit: null })).toBe("Unlimited");
    expect(describeUsage(null)).toBe("Unlimited");
  });

  it("describes the remaining allowance", () => {
    expect(describeRemaining(PAYLOAD.limits[0])).toBe("2.0 GB left");
    expect(describeRemaining(PAYLOAD.limits[1])).toBe("90 left");
    expect(describeRemaining(PAYLOAD.limits[2])).toBe("Unlimited");
  });
});

describe("QuotaWidget", () => {
  beforeEach(() => {
    Quota.reset();
    vi.spyOn(m, "request").mockResolvedValue(PAYLOAD);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Quota.reset();
    root?.remove();
  });

  it("renders the primary dimension with usage and a progress bar", () => {
    Quota.data = PAYLOAD;

    const element = render(QuotaWidget);

    expect(element.textContent).toContain("Storage");
    expect(element.textContent).toContain("2.0 GB / 4.0 GB");
    expect(element.querySelector(".progress-bar").style.width).toBe("50%");
    expect(element.querySelector(".progress-bar").className).toContain("bg-success");
    expect(element.querySelector("button").getAttribute("aria-label")).toContain("50.0%");
  });

  it("warns when the quota is exhausted", () => {
    Quota.data = {
      ...PAYLOAD,
      limits: [{ ...PAYLOAD.limits[0], used: 4 * 1024 ** 3, remaining: 0, percent: 100 }],
    };

    const element = render(QuotaWidget);

    expect(element.querySelector(".progress-bar").className).toContain("bg-danger");
    expect(element.textContent).toContain("Over quota");
  });

  it("renders nothing when quotas are disabled", () => {
    Quota.data = { enabled: false, source: null, limits: [] };

    const element = render(QuotaWidget);

    expect(element.textContent).toBe("");
  });

  it("renders a no-limits button when nothing is capped", () => {
    Quota.data = {
      enabled: true,
      source: null,
      limits: [{ key: "bytes", label: "Storage", limit: null, unit: "bytes", used: 0, remaining: null, percent: null }],
    };

    const element = render(QuotaWidget);

    expect(element.textContent).toContain("No limits");
  });

  it("offers a retry when the payload could not be loaded", async () => {
    vi.restoreAllMocks();
    vi.spyOn(m, "request").mockRejectedValue(new Error("boom"));
    await Quota.load();

    const element = render(QuotaWidget);

    expect(element.textContent).toContain("Quota unavailable");
  });
});

describe("QuotaIndicator", () => {
  beforeEach(() => {
    Quota.reset();
    vi.spyOn(m, "request").mockResolvedValue(PAYLOAD);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Quota.reset();
    root?.remove();
  });

  const withBytesPercent = (percent) => ({
    ...PAYLOAD,
    limits: [{ ...PAYLOAD.limits[0], percent }],
  });

  it("shows the rounded percentage in a neutral chip", () => {
    Quota.data = PAYLOAD;

    const element = render(QuotaIndicator);
    const button = element.querySelector("button");

    expect(button.textContent).toContain("50%");
    expect(button.querySelector(".fa-database")).not.toBeNull();
    expect(button.className).toContain("btn-outline-secondary");
    // The aria-label keeps full precision while the chip stays narrow.
    expect(button.getAttribute("aria-label")).toContain("50.0%");
  });

  it("switches to warning and danger colors by threshold", () => {
    Quota.data = withBytesPercent(75);
    expect(render(QuotaIndicator).querySelector("button").className)
      .toContain("btn-outline-warning");

    Quota.data = withBytesPercent(95);
    expect(render(QuotaIndicator).querySelector("button").className)
      .toContain("btn-outline-danger");
  });

  it("flags over-quota with a solid danger chip", () => {
    Quota.data = withBytesPercent(100);

    const element = render(QuotaIndicator);
    const button = element.querySelector("button");

    expect(button.className).toContain("btn-danger");
    expect(button.textContent).toContain("100%");
    expect(button.querySelector(".fa-exclamation-triangle")).not.toBeNull();
  });

  it("renders an infinity chip when nothing is capped", () => {
    Quota.data = { enabled: true, source: null, limits: [] };

    const element = render(QuotaIndicator);

    expect(element.querySelector("button").textContent).toContain("∞");
  });

  it("renders nothing when quotas are disabled", () => {
    Quota.data = { enabled: false, source: null, limits: [] };

    const element = render(QuotaIndicator);

    expect(element.textContent).toBe("");
  });

  it("shows a stable placeholder while the payload loads", () => {
    Quota.data = null;

    const element = render(QuotaIndicator);
    const button = element.querySelector("button");

    expect(button.disabled).toBe(true);
    expect(button.querySelector(".fa-database")).not.toBeNull();
  });
});

describe("QuotaModal", () => {
  beforeEach(() => {
    Quota.reset();
    vi.spyOn(m, "request").mockResolvedValue(PAYLOAD);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Quota.reset();
    root?.remove();
  });

  it("lists every dimension with its remaining allowance", () => {
    Quota.data = PAYLOAD;

    const element = render(QuotaModal, { modalId: ["modal"], modalShow: true });

    expect(element.textContent).toContain("Storage quota");
    expect(element.textContent).toContain("Storage");
    expect(element.textContent).toContain("Items");
    expect(element.textContent).toContain("Max file size");
    expect(element.textContent).toContain("2.0 GB left");
    expect(element.textContent).toContain("Free up space");
    // No tombstones pending: the awaiting-deletion note stays hidden.
    expect(element.textContent).not.toContain("waiting for permanent deletion");
    // The per-file limit has no progress bar of its own.
    expect(element.querySelectorAll(".progress")).toHaveLength(2);
  });

  it("shows a loading indicator before the payload arrives", () => {
    const element = render(QuotaModal, { modalId: ["modal"], modalShow: true });

    expect(element.textContent).toContain("Loading quota");
  });

  it("renders a refresh button in the footer", () => {
    Quota.data = PAYLOAD;
    const element = render(QuotaModal, { modalId: ["modal"], modalShow: true });
    Quota.loading = false;
    m.render(element, m(QuotaModal, { modalId: ["modal"], modalShow: true }));

    const buttons = Array.from(element.querySelectorAll("button"));
    const refreshButton = buttons.find((button) => button.textContent.includes("Refresh"));

    expect(refreshButton).not.toBeUndefined();
    expect(refreshButton.disabled).toBe(false);
  });

  it("disables the refresh button while loading", () => {
    Quota.data = PAYLOAD;
    const element = render(QuotaModal, { modalId: ["modal"], modalShow: true });
    Quota.loading = true;
    m.render(element, m(QuotaModal, { modalId: ["modal"], modalShow: true }));

    const buttons = Array.from(element.querySelectorAll("button"));
    const refreshButton = buttons.find((button) => button.textContent.includes("Refresh"));

    expect(refreshButton.disabled).toBe(true);
  });

  it("refreshes the quota when the refresh button is clicked", () => {
    Quota.data = PAYLOAD;
    const refresh = vi.spyOn(Quota, "refresh").mockResolvedValue(PAYLOAD);

    const element = render(QuotaModal, { modalId: ["modal"], modalShow: true });
    Quota.loading = false;
    m.render(element, m(QuotaModal, { modalId: ["modal"], modalShow: true }));

    const buttons = Array.from(element.querySelectorAll("button"));
    const refreshButton = buttons.find((button) => button.textContent.includes("Refresh"));

    refreshButton.click();

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("shows a waiting-for-deletion note when bytes are still pending", () => {
    Quota.data = { ...PAYLOAD, pending_bytes: 2 * 1024 ** 3 };

    const element = render(QuotaModal, { modalId: ["modal"], modalShow: true });

    expect(element.textContent).toContain("2.0 GB waiting for permanent deletion");
  });
});
