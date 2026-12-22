import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";
import stream from "mithril/stream";

vi.mock("@polyfile/core/ui-kit/modal", () => ({
  Modal: Object.assign(
    (attrs, children) => m(".modal-dialog", children),
    { modalHeader: (props) => m("header", props.title) },
  ),
  closeModal: vi.fn(),
  showModal: vi.fn(),
}));

import { closeModal } from "@polyfile/core/ui-kit/modal";
import { DashboardFsNode } from "../../models/DashboardFsNode";
import { DashboardFsNodeList } from "../../services/DashboardFsNodeList";
import { Quota } from "../../services/Quota";
import {
  RenameFsNodeModal,
  sendRenameFsNodeRequest,
} from "../RenameFsNodeModal";

const NODE_ID = "11111111-1111-1111-1111-111111111111";

const makeNode = (name = "old.txt") => new DashboardFsNode({
  id: NODE_ID,
  name,
});

const createVnode = (fsNode, name = "new.txt") => ({
  attrs: { modalId: ["modal"], fsNode },
  state: {
    fsNode,
    valueStream: stream(name),
    fieldErrors: [],
    error: null,
  },
});

describe("RenameFsNodeModal", () => {
  beforeEach(() => {
    DashboardFsNodeList.current = { id: "22222222-2222-2222-2222-222222222222" };
    DashboardFsNodeList.elements = [];
    Quota.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(closeModal).mockClear();
    Quota.reset();
  });

  it("prefills the current node name", () => {
    const fsNode = makeNode("report.txt");
    const vnode = { attrs: { fsNode }, state: {} };

    RenameFsNodeModal.oninit(vnode);

    expect(vnode.state.valueStream()).toBe("report.txt");
    expect(vnode.state.fieldErrors).toEqual([]);
  });
});

describe("sendRenameFsNodeRequest()", () => {
  beforeEach(() => {
    DashboardFsNodeList.current = { id: "22222222-2222-2222-2222-222222222222" };
    DashboardFsNodeList.elements = [];
    Quota.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(closeModal).mockClear();
    Quota.reset();
  });

  it("renames the node by UUID and closes the modal", async () => {
    const fsNode = makeNode();
    DashboardFsNodeList.elements = [fsNode];
    const request = vi.spyOn(m, "request").mockResolvedValue({
      id: NODE_ID,
      name: "new.txt",
      modified_at: "2026-02-01T00:00:00Z",
    });
    const vnode = createVnode(fsNode, "new.txt");

    await sendRenameFsNodeRequest(vnode);

    expect(request).toHaveBeenCalledWith(`/api/v1/fs-node/${NODE_ID}/`, {
      method: "PATCH",
      body: { name: "new.txt" },
    });
    expect(fsNode.name).toBe("new.txt");
    expect(closeModal).toHaveBeenCalledWith(vnode.attrs.modalId);
  });

  it("shows a conflict message and keeps the modal open", async () => {
    const fsNode = makeNode();
    vi.spyOn(m, "request").mockRejectedValue({
      code: 409,
      response: { detail: 'File named "taken.txt" already exists' },
    });
    const vnode = createVnode(fsNode, "taken.txt");

    await sendRenameFsNodeRequest(vnode);

    expect(vnode.state.fieldErrors).toEqual([
      'File named "taken.txt" already exists',
    ]);
    expect(closeModal).not.toHaveBeenCalled();
  });

  it("unwraps object-shaped validation details", async () => {
    const fsNode = makeNode();
    vi.spyOn(m, "request").mockRejectedValue({
      code: 400,
      response: {
        detail: {
          name: ["Name contains reserved characters"],
        },
      },
    });
    const vnode = createVnode(fsNode, "valid.txt");

    await sendRenameFsNodeRequest(vnode);

    expect(vnode.state.fieldErrors).toEqual([
      "Name contains reserved characters",
    ]);
    expect(vnode.state.fieldErrors[0]).not.toContain("[object Object]");
    expect(closeModal).not.toHaveBeenCalled();
  });

  it("does not send a request for an unchanged name", async () => {
    const fsNode = makeNode("old.txt");
    const request = vi.spyOn(m, "request");
    const vnode = createVnode(fsNode, "old.txt");

    await sendRenameFsNodeRequest(vnode);

    expect(request).not.toHaveBeenCalled();
    expect(closeModal).not.toHaveBeenCalled();
  });

  it("does not send an invalid name", async () => {
    const fsNode = makeNode();
    const request = vi.spyOn(m, "request");
    const vnode = createVnode(fsNode, "a/b");

    await sendRenameFsNodeRequest(vnode);

    expect(request).not.toHaveBeenCalled();
    expect(vnode.state.fieldErrors.length).toBe(1);
    expect(closeModal).not.toHaveBeenCalled();
  });

  it("refreshes the quota on a quota rejection", async () => {
    const fsNode = makeNode();
    vi.spyOn(m, "request").mockRejectedValue({
      code: 507,
      response: { detail: "Insufficient storage" },
    });
    const refreshSpy = vi.spyOn(Quota, "refresh").mockResolvedValue({ enabled: true, limits: [] });
    const vnode = createVnode(fsNode, "new.txt");

    await sendRenameFsNodeRequest(vnode);

    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(closeModal).not.toHaveBeenCalled();
  });

  it("marks the modal as loading while the rename request is in flight", async () => {
    const fsNode = makeNode();
    DashboardFsNodeList.elements = [fsNode];
    const deferred = {};
    vi.spyOn(m, "request").mockImplementation(
      () => new Promise((resolve) => { deferred.resolve = resolve; }),
    );
    const vnode = {
      attrs: { modalId: ["modal"], fsNode },
      state: {
        fsNode,
        valueStream: stream("new.txt"),
        fieldErrors: [],
        error: null,
        loading: false,
      },
    };

    sendRenameFsNodeRequest(vnode);
    expect(vnode.state.loading).toBe(true);

    deferred.resolve({ id: NODE_ID, name: "new.txt", modified_at: "2026-02-01T00:00:00Z" });
    await vi.waitFor(() => {
      expect(vnode.state.loading).toBe(false);
    });
  });

  it("prefills the suggested name of an upload instead of a node's name", () => {
    const vnode = { attrs: { name: "a.txt (1)" }, state: {} };

    RenameFsNodeModal.oninit(vnode);

    expect(vnode.state.valueStream()).toBe("a.txt (1)");
  });
});

// The modal is reused as a "name this upload" prompt, where there is no node.
describe("RenameFsNodeModal upload-as prompt", () => {
  const makePrompt = (value) => ({
    attrs: {
      modalId: ["modal"],
      name: value,
      title: "Upload as…",
      confirmLabel: "Upload as…",
      onConfirm: vi.fn(),
    },
    state: { fsNode: null, valueStream: stream(value), fieldErrors: [], error: null },
  });

  it("hands the typed name back without calling the rename API", async () => {
    const vnode = makePrompt("a.txt");
    const renameSpy = vi.spyOn(DashboardFsNodeList, "renameFsNode");

    await sendRenameFsNodeRequest(vnode);

    expect(vnode.attrs.onConfirm).toHaveBeenCalledWith("a.txt");
    expect(closeModal).toHaveBeenCalledWith(["modal"]);
    expect(renameSpy).not.toHaveBeenCalled();
  });

  it("does not submit an invalid name", async () => {
    const vnode = makePrompt("");
    vnode.state.valueStream = stream("<bad:name>.");

    await sendRenameFsNodeRequest(vnode);

    expect(vnode.attrs.onConfirm).not.toHaveBeenCalled();
  });

  it("enables submit and shows the prompt labels even without a node", () => {
    const rendered = RenameFsNodeModal.view(makePrompt("a.txt"));
    const found = { labels: [], submit: null };

    const walk = (node) => {
      if (!node || typeof node !== "object") {
        return;
      }
      const children = Array.isArray(node.children)
        ? node.children
        : [node.children];
      for (const child of children) {
        if (typeof child === "string") {
          found.labels.push(child);
        } else {
          walk(child);
        }
      }
      if (node.attrs?.type === "submit") {
        found.submit = node;
      }
    };

    walk(rendered);

    expect(found.labels).toContain("Upload as…");
    expect(found.submit?.attrs?.disabled).toBe(false);
  });

  it("never marks loading for the prompt path", async () => {
    const vnode = makePrompt("a.txt");

    await sendRenameFsNodeRequest(vnode);

    expect(vnode.attrs.onConfirm).toHaveBeenCalledWith("a.txt");
    expect(vnode.state.loading).not.toBe(true);
  });
});
