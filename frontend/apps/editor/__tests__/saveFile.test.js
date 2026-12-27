import { describe, expect, it, vi } from "vitest";

import { saveEditorFile } from "../saveFile";

const TOUCH_URL = "/api/v1/fs-node/touch";

describe("saveEditorFile", () => {
  it("opens a replace session and uploads the bytes to it", async () => {
    const request = vi.fn((url, options) => {
      if (url === TOUCH_URL) {
        return { upload_url: "/upload/token/" };
      }
      expect(options.method).toBe("POST");
      expect(options.body).toBeInstanceOf(Blob);
      // Raw body upload: the serializer must pass the value through untouched.
      expect(options.serialize(options.body)).toBe(options.body);
      return {};
    });

    await saveEditorFile({
      name: "notes.md",
      parentId: "parent-uuid",
      text: "hello",
      request,
    });

    expect(request).toHaveBeenCalledWith(TOUCH_URL, {
      method: "POST",
      body: { name: "notes.md", parent_id: "parent-uuid", replace: true },
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0]).toBe("/upload/token/");
  });

  it("propagates touch failures without attempting the upload", async () => {
    const request = vi.fn(() => {
      throw new Error("boom");
    });

    await expect(
      saveEditorFile({ name: "a.txt", parentId: null, text: "", request }),
    ).rejects.toThrow("boom");
    expect(request).toHaveBeenCalledTimes(1);
  });
});