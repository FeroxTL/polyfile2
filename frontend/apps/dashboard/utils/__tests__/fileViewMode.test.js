import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadFileViewMode, saveFileViewMode } from "../fileViewMode";
import { DEFAULT_FILE_VIEW_MODE } from "@polyfile/core/components/FsNodeListView";

const STORAGE_KEY = "polyfile.fileViewMode";
let storageData = {};

const stubStorage = () => {
  vi.stubGlobal("localStorage", {
    getItem: (key) => (key in storageData ? storageData[key] : null),
    setItem: (key, value) => {
      storageData[key] = value;
    },
  });
};

beforeEach(() => {
  storageData = {};
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fileViewMode storage", () => {
  it("returns the default when nothing is stored", () => {
    stubStorage();

    expect(loadFileViewMode()).toBe(DEFAULT_FILE_VIEW_MODE);
  });

  it("returns the stored mode when it is valid", () => {
    storageData[STORAGE_KEY] = "tiles";
    stubStorage();

    expect(loadFileViewMode()).toBe("tiles");
  });

  it("falls back to the default for an invalid stored value", () => {
    storageData[STORAGE_KEY] = "carousel";
    stubStorage();

    expect(loadFileViewMode()).toBe(DEFAULT_FILE_VIEW_MODE);
  });

  it("persists the chosen mode", () => {
    stubStorage();

    saveFileViewMode("xl-icons");

    expect(storageData[STORAGE_KEY]).toBe("xl-icons");
  });

  it("degrades when localStorage is unavailable", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("private mode");
      },
      setItem: () => {
        throw new Error("private mode");
      },
    });

    expect(loadFileViewMode()).toBe(DEFAULT_FILE_VIEW_MODE);
    expect(() => saveFileViewMode("table")).not.toThrow();
  });
});
