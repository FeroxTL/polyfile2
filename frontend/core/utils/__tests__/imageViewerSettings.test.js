import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_LOAD_ORIGINAL_ON_ZOOM,
  loadOriginalOnZoom,
  saveOriginalOnZoom,
} from "../imageViewerSettings";

const STORAGE_KEY = "polyfile.imageViewerLoadOriginalOnZoom";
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

describe("imageViewerSettings storage", () => {
  it("defaults to on when nothing is stored", () => {
    stubStorage();

    expect(loadOriginalOnZoom()).toBe(true);
    expect(DEFAULT_LOAD_ORIGINAL_ON_ZOOM).toBe(true);
  });

  it("returns the stored value when it is false", () => {
    storageData[STORAGE_KEY] = "false";
    stubStorage();

    expect(loadOriginalOnZoom()).toBe(false);
  });

  it("falls back to the default for an invalid stored value", () => {
    storageData[STORAGE_KEY] = "yes";
    stubStorage();

    expect(loadOriginalOnZoom()).toBe(DEFAULT_LOAD_ORIGINAL_ON_ZOOM);
  });

  it("persists the chosen value", () => {
    stubStorage();

    saveOriginalOnZoom(false);
    expect(storageData[STORAGE_KEY]).toBe("false");

    saveOriginalOnZoom(true);
    expect(storageData[STORAGE_KEY]).toBe("true");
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

    expect(loadOriginalOnZoom()).toBe(DEFAULT_LOAD_ORIGINAL_ON_ZOOM);
    expect(() => saveOriginalOnZoom(false)).not.toThrow();
  });
});