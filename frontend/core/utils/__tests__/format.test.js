import { describe, expect, it } from "vitest";

import { formatBytes } from "../format";

describe("formatBytes()", () => {
  it("formats zero and missing values as 0 B", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(null)).toBe("0 B");
    expect(formatBytes()).toBe("0 B");
    expect(formatBytes("not a number")).toBe("0 B");
  });

  it("formats bytes without decimals", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1023)).toBe("1023 B");
  });

  it("formats larger units with one decimal", () => {
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
    expect(formatBytes(2.5 * 1024 * 1024 * 1024)).toBe("2.5 GB");
  });

  it("clamps at the largest unit", () => {
    // 1 PiB stays expressed in TB instead of overflowing the unit list.
    expect(formatBytes(1024 ** 5)).toBe("1024.0 TB");
  });
});
