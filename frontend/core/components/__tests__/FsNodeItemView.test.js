// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { FsNodeItemView, navigateFsNode } from "../FsNodeItemView";
import { ImageViewerModal } from "../ImageViewerModal";
import { showModal } from "@polyfile/core/ui-kit/modal";
import { FsNodeList } from "../../services/FsNodeList";
import { PREVIEW_RETRY_DELAYS_MS } from "../../utils/previewRetry";

// The viewer opens through showModal; mock it so navigateFsNode calls stay
// observable and no modal is mounted.
vi.mock("@polyfile/core/ui-kit/modal", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    showModal: vi.fn(),
  };
});

const makeFsNode = (id = "1", overrides = {}) => ({
  id,
  name: `${id}.txt`,
  type: "file",
  selected: false,
  ...overrides,
});

const renderItem = (fsnodeList, fsNode) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  m.render(root, m(FsNodeItemView, { fsnodeList, fsNode }));
  return root.querySelector("li");
};

const renderItems = (fsnodeList, fsNodes) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  m.render(root, fsNodes.map((fsNode) => m(FsNodeItemView, { fsnodeList, fsNode })));
  return Array.from(root.querySelectorAll("li"));
};

const click = (element, init = {}) => {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
};

/**
 * Render one row and return the node inside its icon slot.
 *
 * @param {Object} fsNode - The node to render.
 * @returns {{root: HTMLElement, icon: Element, rerender: Function}} Rendered pieces.
 */
const renderIcon = (fsNode) => {
  const fsnodeList = { selectFsNode: vi.fn(), elements: [fsNode] };
  const root = document.createElement("div");
  document.body.appendChild(root);
  const rerender = () => m.render(root, m(FsNodeItemView, { fsnodeList, fsNode }));
  rerender();
  return { root, rerender, icon: root.querySelector(".fsnode-icon") };
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("FsNodeItemView", () => {
  it("truncates long names instead of wrapping the row", () => {
    const fsNode = makeFsNode("1", { name: "x".repeat(300) });
    const li = renderItem({ selectFsNode: vi.fn() }, fsNode);
    const nameSpan = li.querySelector(".text-truncate");

    // The row is a flex container: the name must shrink below its content
    // width (min-width: 0) and clip with an ellipsis, never wrap.
    expect(nameSpan).not.toBeNull();
    expect(nameSpan.getAttribute("title")).toBe(fsNode.name);
  });

  it("reports row semantics for assistive technology", () => {
    const li = renderItem({ selectFsNode: vi.fn() }, makeFsNode("1", { selected: true }));

    expect(li.getAttribute("role")).toBe("option");
    expect(li.getAttribute("aria-selected")).toBe("true");
  });

  it("passes no modifiers for a plain click", () => {
    const fsNode = makeFsNode("1");
    const fsnodeList = { selectFsNode: vi.fn() };
    const li = renderItem(fsnodeList, fsNode);

    click(li);

    expect(fsnodeList.selectFsNode).toHaveBeenCalledWith(fsNode, { additive: false, range: false });
  });

  it("passes additive for a Ctrl-click", () => {
    const fsNode = makeFsNode("1");
    const fsnodeList = { selectFsNode: vi.fn() };
    const li = renderItem(fsnodeList, fsNode);

    click(li, { ctrlKey: true });

    expect(fsnodeList.selectFsNode).toHaveBeenCalledWith(fsNode, { additive: true, range: false });
  });

  it("passes additive for a Cmd-click on macOS", () => {
    const fsNode = makeFsNode("1");
    const fsnodeList = { selectFsNode: vi.fn() };
    const li = renderItem(fsnodeList, fsNode);

    click(li, { metaKey: true });

    expect(fsnodeList.selectFsNode).toHaveBeenCalledWith(fsNode, { additive: true, range: false });
  });

  it("passes range for a Shift-click", () => {
    const fsNode = makeFsNode("1");
    const fsnodeList = { selectFsNode: vi.fn() };
    const li = renderItem(fsnodeList, fsNode);

    click(li, { shiftKey: true });

    expect(fsnodeList.selectFsNode).toHaveBeenCalledWith(fsNode, { additive: false, range: true });
  });
});

describe("FsNodeItemView roving focus", () => {
  it("keeps exactly one tabbable row, defaulting to the first", () => {
    const first = makeFsNode("1");
    const second = makeFsNode("2");
    const fsnodeList = { cursorId: null, elements: [first, second], selectFsNode: vi.fn() };

    const [firstRow, secondRow] = renderItems(fsnodeList, [first, second]);

    expect(firstRow.getAttribute("tabindex")).toBe("0");
    expect(secondRow.getAttribute("tabindex")).toBe("-1");
  });

  it("moves the tab stop to the cursor row", () => {
    const first = makeFsNode("1");
    const second = makeFsNode("2");
    const fsnodeList = { cursorId: "2", elements: [first, second], selectFsNode: vi.fn() };

    const [firstRow, secondRow] = renderItems(fsnodeList, [first, second]);

    expect(firstRow.getAttribute("tabindex")).toBe("-1");
    expect(secondRow.getAttribute("tabindex")).toBe("0");
  });

  it("focuses the cursor row when the service requests it", () => {
    const first = makeFsNode("1");
    const second = makeFsNode("2");
    const fsnodeList = {
      cursorId: "2",
      cursorFocusPending: true,
      elements: [first, second],
      selectFsNode: vi.fn(),
    };

    const [, secondRow] = renderItems(fsnodeList, [first, second]);

    expect(document.activeElement).toBe(secondRow);
    expect(fsnodeList.cursorFocusPending).toBe(false);
  });

  it("gives the cursor row DOM focus after an arrow-key move selects it", () => {
    const list = new FsNodeList();
    const first = makeFsNode("1");
    const second = makeFsNode("2");
    list.elements = [first, second];
    const root = document.createElement("div");
    document.body.appendChild(root);
    const rerender = () => m.render(root, list.elements.map(
      (fsNode) => m(FsNodeItemView, { fsnodeList: list, fsNode }),
    ));
    rerender();

    // What the arrow-key shortcut handler does between key presses.
    list.moveCursor(1);
    list.selectFsNode(list.elements[0]);
    rerender();

    expect(document.activeElement).toBe(root.querySelector("li"));
  });
});

describe("FsNodeItemView icon", () => {
  it("renders a lazy thumbnail when the node has a preview", () => {
    const { icon } = renderIcon(makeFsNode("1", {
      name: "photo.jpg",
      mime_type: "image/jpeg",
      preview_urls: { thumb: "/api/v1/fs-node/1/preview/thumb/" },
    }));

    const img = icon.querySelector("img");

    expect(img.getAttribute("src")).toBe("/api/v1/fs-node/1/preview/thumb/");
    expect(img.getAttribute("loading")).toBe("lazy");
  });

  it("retries a locked thumbnail with a growing delay", () => {
    vi.useFakeTimers();
    vi.spyOn(m, "redraw").mockImplementation(() => null);
    const { icon, rerender } = renderIcon(makeFsNode("1", {
      name: "photo.jpg",
      mime_type: "image/jpeg",
      preview_urls: { thumb: "/preview/thumb/" },
    }));

    icon.querySelector("img").dispatchEvent(new Event("error"));
    vi.advanceTimersByTime(PREVIEW_RETRY_DELAYS_MS[0] - 1);
    rerender();
    expect(icon.querySelector("img").getAttribute("src")).toBe("/preview/thumb/");

    vi.advanceTimersByTime(1);
    rerender();
    expect(icon.querySelector("img").getAttribute("src")).toBe("/preview/thumb/?preview_retry=1");

    icon.querySelector("img").dispatchEvent(new Event("error"));
    vi.advanceTimersByTime(PREVIEW_RETRY_DELAYS_MS[1] - 1);
    rerender();
    expect(icon.querySelector("img").getAttribute("src")).toBe("/preview/thumb/?preview_retry=1");

    vi.advanceTimersByTime(1);
    rerender();
    expect(icon.querySelector("img").getAttribute("src")).toBe("/preview/thumb/?preview_retry=2");
  });

  it("falls back to the type icon when thumbnail retries are exhausted", () => {
    vi.useFakeTimers();
    vi.spyOn(m, "redraw").mockImplementation(() => null);
    const { icon, rerender } = renderIcon(makeFsNode("1", {
      name: "photo.jpg",
      mime_type: "image/jpeg",
      preview_urls: { thumb: "/preview/thumb/" },
    }));

    for (const delay of PREVIEW_RETRY_DELAYS_MS) {
      icon.querySelector("img").dispatchEvent(new Event("error"));
      vi.advanceTimersByTime(delay);
      rerender();
    }
    icon.querySelector("img").dispatchEvent(new Event("error"));
    rerender();

    expect(icon.querySelector("img")).toBeNull();
    expect(icon.querySelector("i").className).toContain("fa-file-image");
  });

  it("renders a type icon instead of a thumbnail when there is no preview", () => {
    const { icon } = renderIcon(makeFsNode("1", {
      name: "archive.zip",
      mime_type: "application/zip",
      preview_urls: {},
    }));

    expect(icon.querySelector("img")).toBeNull();
    expect(icon.querySelector("i").className).toContain("fa-file-zipper");
  });

  it("renders the folder icon for directories", () => {
    const { icon } = renderIcon(makeFsNode("1", {
      name: "docs",
      type: "directory",
      preview_urls: {},
    }));

    expect(icon.querySelector("i").className).toContain("fa-folder");
  });
});

describe("navigateFsNode", () => {
  const photo = makeFsNode("1", {name: "photo.png", mime_type: "image/png"});
  const clip = makeFsNode("2", {name: "clip.mp4", mime_type: "video/mp4"});
  const doc = makeFsNode("3", {name: "report.docx", mime_type: "application/octet-stream"});
  const pdf = makeFsNode("4", {
    name: "manual.pdf",
    mime_type: "application/pdf",
    download_url: "/d/manual.pdf",
  });
  const folder = makeFsNode("5", {name: "docs", type: "directory"});

  beforeEach(() => {
    showModal.mockClear();
    vi.spyOn(window, "open").mockImplementation(() => null);
  });

  it("opens the viewer with only the media files of the listing", () => {
    const fsnodeList = {elements: [photo, doc, clip, folder]};

    navigateFsNode(photo, null, fsnodeList);

    expect(showModal).toHaveBeenCalledWith(ImageViewerModal, {
      currentImg: photo,
      items: [photo, clip],
    });
  });

  it("keeps an unviewable clicked file in the carousel next to the media files", () => {
    const fsnodeList = {elements: [photo, doc, clip]};

    navigateFsNode(doc, null, fsnodeList);

    expect(showModal).toHaveBeenCalledWith(ImageViewerModal, {
      currentImg: doc,
      items: [photo, doc, clip],
    });
  });

  it("opens a PDF in a new tab without the viewer", () => {
    const fsnodeList = {elements: [photo, pdf]};

    navigateFsNode(pdf, null, fsnodeList);

    expect(window.open).toHaveBeenCalledWith(pdf.download_url);
    expect(showModal).not.toHaveBeenCalled();
  });

  it("forces a clicked file missing from the listing into the carousel", () => {
    const fsnodeList = {elements: [photo]};

    navigateFsNode(doc, null, fsnodeList);

    expect(showModal).toHaveBeenCalledWith(ImageViewerModal, {
      currentImg: doc,
      items: [doc, photo],
    });
  });

  it("passes the URL expiry callback through to the viewer", () => {
    const fsnodeList = {elements: [photo]};
    const onUrlsExpired = vi.fn(() => Promise.resolve([]));

    navigateFsNode(photo, null, fsnodeList, null, onUrlsExpired);

    expect(showModal).toHaveBeenCalledWith(ImageViewerModal, {
      currentImg: photo,
      items: [photo],
      onUrlsExpired,
    });
  });

  describe("text editor branch", () => {
    const notes = makeFsNode("10", {
      name: "notes.txt",
      mime_type: "text/plain",
      size: 1024,
    });

    it("opens the standalone editor for a text file on the dashboard", () => {
      const fsnodeList = {openInEditor: true, elements: [notes]};

      navigateFsNode(notes, null, fsnodeList);

      expect(window.open).toHaveBeenCalledWith("/editor/10/");
      expect(showModal).not.toHaveBeenCalled();
    });

    it("keeps the viewer card outside the dashboard (public shares)", () => {
      const fsnodeList = {elements: [notes]};

      navigateFsNode(notes, null, fsnodeList);

      expect(window.open).not.toHaveBeenCalled();
      expect(showModal).toHaveBeenCalledWith(ImageViewerModal, {
        currentImg: notes,
        items: [notes],
      });
    });

    it("falls back to the viewer card for files bigger than 5 MB", () => {
      const big = makeFsNode("11", {
        name: "big.txt",
        mime_type: "text/plain",
        size: 5 * 1024 * 1024 + 1,
      });
      const fsnodeList = {openInEditor: true, elements: [big]};

      navigateFsNode(big, null, fsnodeList);

      expect(window.open).not.toHaveBeenCalled();
      expect(showModal).toHaveBeenCalledWith(ImageViewerModal, {
        currentImg: big,
        items: [big],
      });
    });

    it("opens the editor at exactly the 5 MB boundary", () => {
      const exact = makeFsNode("12", {
        name: "exact.txt",
        mime_type: "text/plain",
        size: 5 * 1024 * 1024,
      });
      const fsnodeList = {openInEditor: true, elements: [exact]};

      navigateFsNode(exact, null, fsnodeList);

      expect(window.open).toHaveBeenCalledWith("/editor/12/");
      expect(showModal).not.toHaveBeenCalled();
    });
  });
});
