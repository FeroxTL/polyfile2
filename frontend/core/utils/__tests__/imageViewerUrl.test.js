// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import {
  clearImageUrl,
  pushImageUrl,
  readImageUrl,
  replaceImageUrl,
} from "../imageViewerUrl";

const IMAGE_ID = "11111111-1111-1111-1111-111111111111";

describe("imageViewerUrl", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/files/notes");
  });

  describe("readImageUrl()", () => {
    it("returns null when the param is absent", () => {
      expect(readImageUrl()).toBeNull();
    });

    it("returns the param value", () => {
      window.history.replaceState(null, "", `/files/notes?image=${IMAGE_ID}`);

      expect(readImageUrl()).toBe(IMAGE_ID);
    });
  });

  describe("pushImageUrl()", () => {
    it("adds a history entry and keeps the other query params", () => {
      window.history.replaceState(null, "", "/files/notes?q=term");

      pushImageUrl(IMAGE_ID);

      expect(readImageUrl()).toBe(IMAGE_ID);
      expect(window.location.search).toContain("q=term");
      expect(window.history.length).toBeGreaterThan(1);
    });

    it("replaces an existing image param instead of stacking entries", () => {
      window.history.replaceState(null, "", `/files/notes?image=old`);
      const lengthBefore = window.history.length;

      pushImageUrl(IMAGE_ID);

      expect(readImageUrl()).toBe(IMAGE_ID);
      expect(window.history.length).toBe(lengthBefore + 1);
    });
  });

  describe("replaceImageUrl()", () => {
    it("updates the current entry without adding a history entry", () => {
      window.history.replaceState(null, "", `/files/notes?q=term`);
      const lengthBefore = window.history.length;

      replaceImageUrl(IMAGE_ID);

      expect(readImageUrl()).toBe(IMAGE_ID);
      expect(window.location.search).toContain("q=term");
      expect(window.history.length).toBe(lengthBefore);
    });
  });

  describe("clearImageUrl()", () => {
    it("drops the param and keeps the rest of the query", () => {
      window.history.replaceState(null, "", `/files/notes?q=term&image=${IMAGE_ID}`);

      clearImageUrl();

      expect(readImageUrl()).toBeNull();
      expect(window.location.search).toContain("q=term");
    });

    it("leaves the URL untouched when the param is absent", () => {
      const urlBefore = window.location.href;

      clearImageUrl();

      expect(window.location.href).toBe(urlBefore);
    });
  });
});
