import { describe, expect, it } from "vitest";

import { languageKeyFor, loadLanguageExtension } from "../languages";

describe("languageKeyFor", () => {
  it("resolves the language from the mime type", () => {
    expect(languageKeyFor("notes", "text/x-python")).toBe("python");
    expect(languageKeyFor("package", "application/json")).toBe("json");
    expect(languageKeyFor("page.html", "text/html")).toBe("html");
  });

  it("falls back to the extension when the mime type is unknown", () => {
    expect(languageKeyFor("script.PY", "")).toBe("python");
    expect(languageKeyFor("app.jsx", null)).toBe("javascript");
    expect(languageKeyFor("styles.scss", "text/plain")).toBe("css");
  });

  it("returns null for plain or unknown files", () => {
    expect(languageKeyFor("README.txt", "text/plain")).toBeNull();
    expect(languageKeyFor("archive", "")).toBeNull();
    expect(languageKeyFor("", "")).toBeNull();
  });
});

describe("loadLanguageExtension", () => {
  it("builds the extension for a known key", async () => {
    const extension = await loadLanguageExtension("python");

    expect(extension).toBeDefined();
    expect(extension.support).toBeDefined();
  });

  it("returns null for unknown or missing keys", async () => {
    expect(await loadLanguageExtension(null)).toBeNull();
    expect(await loadLanguageExtension("brainfuck")).toBeNull();
  });
});