// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import m from "mithril";

import { FsNodeEmptyDirectoryView } from "../FsNodeEmptyDirectoryView";

const render = (fsnodeList) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  m.render(root, m(FsNodeEmptyDirectoryView, { fsnodeList }));
  return root;
};

describe("FsNodeEmptyDirectoryView", () => {
  it("invites to upload in a writable folder", () => {
    const element = render({ canWrite: true });

    expect(element.textContent).toContain("Select files to upload");
    expect(element.querySelector("input[type='file']")).not.toBeNull();
    expect(element.textContent).not.toContain("read-only");
  });

  it("shows the read-only note in a folder without write access", () => {
    const element = render({ canWrite: false });

    expect(element.textContent).toContain("This folder is read-only");
    expect(element.querySelector("input[type='file']")).toBeNull();
  });

  it("stays writable when the listing has no access payload yet", () => {
    const element = render(null);

    expect(element.querySelector("input[type='file']")).not.toBeNull();
  });
});
