// Unit tests for the pure helpers of the Django admin size widget.
// The script lives with the backend static assets; importing it here skips
// the DOM wiring (no `document` in node) and exposes the conversion helpers.
import { describe, expect, it } from "vitest";

import sizeWidget from "../../../../polyfile/apps/quota/static/quota/js/size_widget.js";

const { toBytes, pickUnit, fromBytes, formatAmount, MULTIPLIERS } = sizeWidget;

describe("size widget toBytes", () => {
  it("multiplies by binary units", () => {
    expect(toBytes("1", "B")).toBe(1);
    expect(toBytes("1", "KB")).toBe(1024);
    expect(toBytes("1.5", "MB")).toBe(1572864);
    expect(toBytes("10", "GB")).toBe(10 * MULTIPLIERS.GB);
    expect(toBytes("2", "TB")).toBe(2 * MULTIPLIERS.TB);
  });

  it("returns null for blank or invalid input", () => {
    expect(toBytes("", "GB")).toBeNull();
    expect(toBytes(null, "GB")).toBeNull();
    expect(toBytes("abc", "GB")).toBeNull();
    expect(toBytes("-5", "GB")).toBeNull();
  });

  it("rejects unknown units", () => {
    expect(() => toBytes("1", "PB")).toThrow(RangeError);
  });
});

describe("size widget pickUnit", () => {
  it("picks the largest unit worth at least one", () => {
    expect(pickUnit(0)).toBe("B");
    expect(pickUnit(512)).toBe("B");
    expect(pickUnit(1024)).toBe("KB");
    expect(pickUnit(1536)).toBe("KB");
    expect(pickUnit(10 * 1024 ** 3)).toBe("GB");
    expect(pickUnit(5 * 1024 ** 4 + 1)).toBe("TB");
  });

  it("falls back to bytes for non-finite values", () => {
    expect(pickUnit(Number.NaN)).toBe("B");
  });
});

describe("size widget fromBytes", () => {
  it("round-trips values that divide evenly", () => {
    expect(fromBytes(10 * 1024 ** 3)).toEqual({ value: "10", unit: "GB" });
    expect(fromBytes(1536)).toEqual({ value: "1.5", unit: "KB" });
    expect(fromBytes(0)).toEqual({ value: "0", unit: "B" });
  });

  it("keeps two decimals for uneven values", () => {
    expect(fromBytes(1_000_000_000)).toEqual({ value: "953.67", unit: "MB" });
  });

  it("returns an empty value for non-finite input", () => {
    expect(fromBytes(Number.NaN)).toEqual({ value: "", unit: "B" });
  });
});

describe("size widget formatAmount", () => {
  it("trims trailing zeros", () => {
    expect(formatAmount(10)).toBe("10");
    expect(formatAmount(1.5)).toBe("1.5");
    expect(formatAmount(953.67431640625)).toBe("953.67");
  });
});
