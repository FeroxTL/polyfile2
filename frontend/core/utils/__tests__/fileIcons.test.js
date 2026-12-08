import { describe, expect, it } from "vitest";

import { getFsNodeIconClass } from "../fileIcons";

const makeFile = (name, mime_type = "") => ({ name, type: "file", mime_type });

describe("getFsNodeIconClass", () => {
  it("returns the folder icon for directories", () => {
    expect(getFsNodeIconClass({ name: "docs", type: "directory" })).toBe("fa-folder");
  });

  it("returns the link icon for shared folder links", () => {
    expect(getFsNodeIconClass({ name: "S", type: "symlink", mime_type: "inode/symlink" }))
      .toBe("fa-folder-tree");
  });

  it("returns the generic file icon when nothing matches", () => {
    expect(getFsNodeIconClass(makeFile("data.bin", "application/octet-stream"))).toBe("fa-file");
    expect(getFsNodeIconClass(makeFile("noextension"))).toBe("fa-file");
  });

  it("maps mime type categories", () => {
    expect(getFsNodeIconClass(makeFile("photo.jpg", "image/jpeg"))).toBe("fa-file-image");
    expect(getFsNodeIconClass(makeFile("song.mp3", "audio/mpeg"))).toBe("fa-file-audio");
    expect(getFsNodeIconClass(makeFile("clip.mp4", "video/mp4"))).toBe("fa-file-video");
    expect(getFsNodeIconClass(makeFile("notes.txt", "text/plain"))).toBe("fa-file-lines");
  });

  it("maps archives by mime subtype", () => {
    expect(getFsNodeIconClass(makeFile("bundle.zip", "application/zip"))).toBe("fa-file-zipper");
    expect(getFsNodeIconClass(makeFile("bundle.tar", "application/x-tar"))).toBe("fa-file-zipper");
    expect(getFsNodeIconClass(makeFile("bundle.tgz", "application/gzip"))).toBe("fa-file-zipper");
    expect(getFsNodeIconClass(makeFile("bundle.7z", "application/x-7z-compressed"))).toBe("fa-file-zipper");
  });

  it("maps office documents by mime type", () => {
    expect(getFsNodeIconClass(makeFile("report.pdf", "application/pdf"))).toBe("fa-file-pdf");
    expect(getFsNodeIconClass(makeFile("report.doc", "application/msword"))).toBe("fa-file-word");
    expect(getFsNodeIconClass(makeFile(
      "report.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ))).toBe("fa-file-word");
    expect(getFsNodeIconClass(makeFile("sheet.xls", "application/vnd.ms-excel"))).toBe("fa-file-excel");
    expect(getFsNodeIconClass(makeFile(
      "sheet.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ))).toBe("fa-file-excel");
    expect(getFsNodeIconClass(makeFile(
      "deck.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ))).toBe("fa-file-powerpoint");
  });

  it("maps structured data to the code icon", () => {
    expect(getFsNodeIconClass(makeFile("data.json", "application/json"))).toBe("fa-file-code");
    expect(getFsNodeIconClass(makeFile("feed.xml", "application/rss+xml"))).toBe("fa-file-code");
  });

  it("falls back to the file extension when the mime type is unknown", () => {
    expect(getFsNodeIconClass(makeFile("archive.zip"))).toBe("fa-file-zipper");
    expect(getFsNodeIconClass(makeFile("archive.ZIP"))).toBe("fa-file-zipper");
    expect(getFsNodeIconClass(makeFile("document.pdf"))).toBe("fa-file-pdf");
    expect(getFsNodeIconClass(makeFile("table.csv"))).toBe("fa-file-csv");
    expect(getFsNodeIconClass(makeFile("script.py"))).toBe("fa-file-code");
    expect(getFsNodeIconClass(makeFile("readme.md"))).toBe("fa-file-lines");
    expect(getFsNodeIconClass(makeFile("movie.mkv"))).toBe("fa-file-video");
  });

  it("prefers the mime type over the extension", () => {
    expect(getFsNodeIconClass(makeFile("archive.zip", "application/pdf"))).toBe("fa-file-pdf");
  });

  it("ignores the extension of hidden files like .gitignore", () => {
    expect(getFsNodeIconClass(makeFile(".gitignore"))).toBe("fa-file");
  });
});
