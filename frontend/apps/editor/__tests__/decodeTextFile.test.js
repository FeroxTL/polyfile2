import { describe, expect, it } from "vitest";

import { decodeTextFile } from "../decodeTextFile";

describe("decodeTextFile", () => {
  it("decodes UTF-8 content as-is", () => {
    const bytes = new TextEncoder().encode("hello привет");
    const { text, lossy } = decodeTextFile(bytes.buffer);

    expect(text).toBe("hello привет");
    expect(lossy).toBe(false);
  });

  it("decodes an empty file without complaints", () => {
    const { text, lossy } = decodeTextFile(new Uint8Array(0).buffer);

    expect(text).toBe("");
    expect(lossy).toBe(false);
  });

  it("flags windows-1251 content as lossy UTF-8", () => {
    // "Привет" in windows-1251: invalid UTF-8 on a strict decode, valid
    // UTF-8 (replacement characters) on the lenient one.
    const cp1251 = new Uint8Array([0xcf, 0xe0, 0xe8, 0xe2, 0xe5, 0xf2]);
    const { text, lossy } = decodeTextFile(cp1251.buffer);

    expect(lossy).toBe(true);
    expect(text.length).toBeGreaterThan(0);
    expect(text).toContain("\uFFFD");
  });

  it("keeps the byte count for the download fallback", () => {
    const bytes = new Uint8Array([0x68, 0x69, 0x21]);
    const { text, lossy, size } = decodeTextFile(bytes.buffer);

    expect(text).toBe("hi!");
    expect(lossy).toBe(false);
    expect(size).toBe(3);
  });
});