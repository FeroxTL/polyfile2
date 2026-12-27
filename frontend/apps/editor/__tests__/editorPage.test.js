// @vitest-environment jsdom
import m from "mithril";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiRequest } from "@polyfile/core/services/apiRequest";
import { EditorPage, loadEditorFile, readEditorData, saveCurrentFile } from "../index";
import { saveEditorFile } from "../saveFile";

vi.mock("@polyfile/core/services/apiRequest", () => ({ apiRequest: vi.fn() }));
vi.mock("../saveFile", () => ({ saveEditorFile: vi.fn() }));

const NODE_ID = "11111111-1111-4111-8111-111111111111";
const PARENT_ID = "22222222-2222-4222-8222-222222222222";
const DATA = {
  node_id: NODE_ID,
  name: "notes.txt",
  size: 11,
  download_url: `/download/${NODE_ID}/`,
};
const DETAIL_URL = `/api/v1/fs-node/${NODE_ID}/`;
const TEXT = "hello world";

// Detail + download responses for a writable plain-text node.
const mockWritableNode = ({ canWrite = true, bytes = new TextEncoder().encode(TEXT).buffer } = {}) => {
  apiRequest.mockImplementation((url) => {
    if (url === DETAIL_URL) {
      return {
        current: {
          parent_id: PARENT_ID,
          mime_type: "text/plain",
          access: { can_write: canWrite },
        },
      };
    }
    // The editor appends a cache-busting query, so match on the path prefix.
    if (url.startsWith(DATA.download_url)) {
      return bytes;
    }
    throw new Error(`Unexpected request: ${url}`);
  });
};

let mountedRoots = [];

const renderPage = async (data = DATA) => {
  const container = document.createElement("div");
  document.body.append(container);
  // Mounting with m.mount (unlike m.render) registers the root, so the page's
  // m.redraw() calls actually re-render after the async load settles.
  m.mount(container, { view: () => m(EditorPage, { data }) });
  mountedRoots.push(container);
  // The load flow is asynchronous; wait until it settles: either the editor
  // host appears, or the placeholder carries a refusal/failure message.
  await vi.waitFor(() => {
    expect(
      container.querySelector(".editor-host")
      || container.querySelector(".editor-placeholder p"),
    ).toBeTruthy();
  });
  return container;
};

const hasButton = (container, label) =>
  Array.from(container.querySelectorAll("button")).some(
    (button) => button.textContent.trim() === label,
  );

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

afterEach(() => {
  mountedRoots.forEach((root) => m.mount(root, null));
  mountedRoots = [];
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("readEditorData", () => {
  // The template embeds the data via Django's json_script tag.
  const appendEditorData = (content) => {
    const element = document.createElement("script");
    element.type = "application/json";
    element.id = "editor-data";
    element.textContent = content;
    document.body.append(element);
  };

  it("parses the embedded node data", () => {
    appendEditorData(JSON.stringify(DATA));

    expect(readEditorData()).toEqual(DATA);
  });

  it("returns null when the element is missing or unreadable", () => {
    expect(readEditorData()).toBeNull();

    appendEditorData("{not json");

    expect(readEditorData()).toBeNull();
  });
});

describe("loadEditorFile", () => {
  it("refuses files larger than the editor limit without downloading", async () => {
    const result = await loadEditorFile({ ...DATA, size: 5242881 });

    expect(result.phase).toBe("refused");
    expect(result.message).toContain("too large");
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it("loads a writable text file for editing", async () => {
    mockWritableNode();

    const result = await loadEditorFile(DATA);

    expect(result).toMatchObject({
      phase: "ready",
      text: TEXT,
      lossy: false,
      parentId: PARENT_ID,
      canWrite: true,
    });
    expect(result.language).toBeNull();
    expect(apiRequest).toHaveBeenCalledWith(DETAIL_URL);
    // The download bypasses the HTTP cache with a unique query parameter.
    expect(apiRequest).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^${DATA.download_url}\\?_=\\d+$`, "u")),
      { responseType: "arraybuffer" },
    );
  });

  it("reports read-only nodes through canWrite", async () => {
    mockWritableNode({ canWrite: false });

    const result = await loadEditorFile(DATA);

    expect(result.phase).toBe("ready");
    expect(result.canWrite).toBe(false);
  });

  it("refuses lossy files when the user declines the warning", async () => {
    const cp1251 = new Uint8Array([0xcf, 0xe0, 0xe8]);
    mockWritableNode({ bytes: cp1251.buffer });
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);

    const result = await loadEditorFile(DATA);

    expect(confirm).toHaveBeenCalledOnce();
    expect(result.phase).toBe("refused");
    expect(result.message).toContain("Download");
  });

  it("keeps lossy files when the user confirms the warning", async () => {
    mockWritableNode({ bytes: new Uint8Array([0xcf, 0xe0]).buffer });
    vi.stubGlobal("confirm", vi.fn(() => true));

    const result = await loadEditorFile(DATA);

    expect(result.phase).toBe("ready");
    expect(result.lossy).toBe(true);
  });

  it("propagates request failures", async () => {
    apiRequest.mockRejectedValue(new Error("offline"));

    await expect(loadEditorFile(DATA)).rejects.toThrow("offline");
  });
});

describe("EditorPage rendering", () => {
  it("mounts CodeMirror into the editor host once the file is ready", async () => {
    mockWritableNode();

    const container = await renderPage();

    expect(container.querySelector(".editor-host")).toBeTruthy();
    expect(container.querySelector(".editor-placeholder")).toBeNull();
    expect(hasButton(container, "Save")).toBe(true);
    expect(hasButton(container, "Download")).toBe(true);
    expect(hasButton(container, "Close")).toBe(true);
    // Regression: when phase flipped loading→ready mithril reused the
    // placeholder <div> (same tag), so `oncreate` never fired and the body
    // stayed empty. The editor must actually contain a CodeMirror view.
    await vi.waitFor(() => {
      expect(container.querySelector(".editor-host .cm-editor")).toBeTruthy();
    });
  });

  it("hides Save for read-only nodes", async () => {
    mockWritableNode({ canWrite: false });

    const container = await renderPage();

    expect(container.querySelector(".editor-host")).toBeTruthy();
    expect(hasButton(container, "Save")).toBe(false);
  });

  it("shows the refusal reason instead of the editor", async () => {
    const container = await renderPage({ ...DATA, size: 5242881 });

    expect(container.querySelector(".editor-placeholder")).toBeTruthy();
    expect(container.textContent).toContain("too large");
    expect(hasButton(container, "Save")).toBe(false);
  });

  it("shows load failures", async () => {
    apiRequest.mockRejectedValue(
      Object.assign(new Error("nope"), { detail: "File not found" }),
    );

    const container = await renderPage();

    expect(container.textContent).toContain("File not found");
    expect(hasButton(container, "Save")).toBe(false);
  });
});

describe("saveCurrentFile", () => {
  const makeState = (overrides = {}) => ({
    canWrite: true,
    saving: false,
    saveError: "",
    dirty: true,
    savedHint: false,
    parentId: PARENT_ID,
    editorView: { state: { doc: { toString: () => "new content", eq: () => true } } },
    ...overrides,
  });

  it("saves the document through the replace-upload flow", async () => {
    saveEditorFile.mockResolvedValue({});
    const state = makeState();

    await saveCurrentFile(state, DATA);

    expect(saveEditorFile).toHaveBeenCalledWith({
      name: DATA.name,
      parentId: PARENT_ID,
      text: "new content",
    });
    expect(state.dirty).toBe(false);
    expect(state.saving).toBe(false);
    expect(state.saveError).toBe("");
  });

  it("surfaces save failures and keeps the document dirty", async () => {
    saveEditorFile.mockRejectedValue(
      Object.assign(new Error("nope"), { detail: "Quota exceeded" }),
    );
    const state = makeState();

    await saveCurrentFile(state, DATA);

    expect(state.saveError).toBe("Quota exceeded");
    expect(state.dirty).toBe(true);
    expect(state.saving).toBe(false);
  });

  it("keeps the document dirty if it changes while the save is in flight", async () => {
    saveEditorFile.mockResolvedValue({});
    // `eq: () => false` simulates the document being edited during the request.
    const state = makeState({
      editorView: { state: { doc: { toString: () => "new content", eq: () => false } } },
    });

    await saveCurrentFile(state, DATA);

    expect(state.dirty).toBe(true);
    expect(state.savedHint).toBe(false);
    expect(state.saveError).toBe("");
  });

  it("does nothing for read-only, in-flight or clean states", async () => {
    saveEditorFile.mockResolvedValue({});

    await saveCurrentFile(makeState({ canWrite: false }), DATA);
    expect(saveEditorFile).not.toHaveBeenCalled();

    await saveCurrentFile(makeState({ saving: true }), DATA);
    expect(saveEditorFile).not.toHaveBeenCalled();

    await saveCurrentFile(makeState({ dirty: false }), DATA);
    expect(saveEditorFile).not.toHaveBeenCalled();
  });
});

describe("save feedback", () => {
  const findSaveButton = (container) =>
    Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent.trim() === "Save",
    );

  const typeIntoEditor = async (container) => {
    await vi.waitFor(() => {
      expect(container.querySelector(".cm-editor")).toBeTruthy();
    });
    const view = EditorView.findFromDOM(container.querySelector(".cm-editor"));
    view.dispatch({ changes: { from: 0, insert: "x" } });
  };

  it("disables Save until the document changes", async () => {
    mockWritableNode();

    const container = await renderPage();
    expect(findSaveButton(container).disabled).toBe(true);

    // A document change must re-enable the button (the update listener asks
    // for a redraw outside Mithril's own event cycle).
    await typeIntoEditor(container);

    await vi.waitFor(() => {
      expect(findSaveButton(container).disabled).toBe(false);
    });
  });

  it("shows a hint and re-disables Save after a successful save", async () => {
    mockWritableNode();
    saveEditorFile.mockResolvedValue({});

    const container = await renderPage();
    await typeIntoEditor(container);
    await vi.waitFor(() => {
      expect(findSaveButton(container).disabled).toBe(false);
    });

    findSaveButton(container).click();

    await vi.waitFor(() => {
      expect(container.textContent).toContain("Saved");
    });
    expect(findSaveButton(container).disabled).toBe(true);
  });
});

describe("beforeunload guard", () => {
  // Oncreate registers a window listener; every test must unregister it.
  let mounted = [];

  const mountPage = async () => {
    const vnode = { state: {}, attrs: { data: DATA } };
    EditorPage.oncreate(vnode);
    mounted.push(vnode);
    await vi.waitFor(() => {
      expect(vnode.state.phase).toBe("ready");
    });
    return vnode;
  };

  afterEach(() => {
    mounted.forEach((vnode) => EditorPage.onremove(vnode));
    mounted = [];
  });

  it("asks the browser before leaving a dirty file", async () => {
    mockWritableNode();
    const vnode = await mountPage();

    vnode.state.dirty = true;
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  });

  it("lets clean files leave without a prompt", async () => {
    mockWritableNode();
    const vnode = await mountPage();

    vnode.state.dirty = false;
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
  });

  it("unregisters the guard on remove", async () => {
    mockWritableNode();
    const vnode = await mountPage();
    vnode.state.dirty = true;

    EditorPage.onremove(vnode);

    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
  });
});