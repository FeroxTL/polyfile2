import { describe, expect, it } from "vitest";

import { isPdf, isTextFile, isViewerMedia } from "../mediaTypes";

const makeNode = (name = "", mime_type = "") => ({ name, type: "file", mime_type });

describe("isViewerMedia", () => {
  it("accepts images", () => {
    expect(isViewerMedia(makeNode("photo.jpg", "image/jpeg"))).toBe(true);
    expect(isViewerMedia(makeNode("photo.png", "IMAGE/PNG"))).toBe(true);
  });

  it("accepts videos", () => {
    expect(isViewerMedia(makeNode("clip.mp4", "video/mp4"))).toBe(true);
    expect(isViewerMedia(makeNode("clip.webm", "video/webm"))).toBe(true);
  });

  it("rejects everything else", () => {
    expect(isViewerMedia(makeNode("notes.txt", "text/plain"))).toBe(false);
    expect(isViewerMedia(makeNode("paper.pdf", "application/pdf"))).toBe(false);
    expect(isViewerMedia(makeNode("noext"))).toBe(false);
  });
});

describe("isPdf", () => {
  it("detects the mime type", () => {
    expect(isPdf(makeNode("paper.pdf", "application/pdf"))).toBe(true);
    expect(isPdf(makeNode("paper.pdf", "APPLICATION/PDF"))).toBe(true);
  });

  it("falls back to the .pdf extension", () => {
    expect(isPdf(makeNode("paper.PDF", ""))).toBe(true);
    expect(isPdf(makeNode("paper.pdf", "application/octet-stream"))).toBe(true);
  });

  it("rejects non-PDF files", () => {
    expect(isPdf(makeNode("photo.jpg", "image/jpeg"))).toBe(false);
    expect(isPdf(makeNode("noext"))).toBe(false);
  });
});

describe("isTextFile", () => {
  it("accepts text mime types", () => {
    expect(isTextFile(makeNode("notes.txt", "text/plain"))).toBe(true);
    expect(isTextFile(makeNode("style.css", "TEXT/CSS"))).toBe(true);
    expect(isTextFile(makeNode("data", "application/json"))).toBe(true);
    expect(isTextFile(makeNode("script", "application/javascript"))).toBe(true);
    expect(isTextFile(makeNode("config", "application/x-yaml"))).toBe(true);
  });

  it("falls back to the extension for unknown mime types", () => {
    expect(isTextFile(makeNode("notes.TXT", ""))).toBe(true);
    expect(isTextFile(makeNode("README.md", "application/octet-stream"))).toBe(true);
    expect(isTextFile(makeNode("script.py", ""))).toBe(true);
    expect(isTextFile(makeNode(".env", ""))).toBe(true);
  });

  it("rejects media and binary files", () => {
    expect(isTextFile(makeNode("photo.jpg", "image/jpeg"))).toBe(false);
    expect(isTextFile(makeNode("clip.mp4", "video/mp4"))).toBe(false);
    expect(isTextFile(makeNode("paper.pdf", "application/pdf"))).toBe(false);
    expect(isTextFile(makeNode("archive.zip", "application/zip"))).toBe(false);
    expect(isTextFile(makeNode("noext", ""))).toBe(false);
  });
});