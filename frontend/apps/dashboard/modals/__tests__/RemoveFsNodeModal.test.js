import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

vi.mock("@polyfile/core/ui-kit/modal", () => ({
  // The view tests walk the vnode tree, so only the components referenced
  // while building it need to exist; rendering is not exercised here.
  Modal: { view: () => null, modalHeader: { view: () => null } },
  closeModal: vi.fn(),
  showModal: vi.fn(),
}));

import { closeModal } from "@polyfile/core/ui-kit/modal";
import Button from "@polyfile/core/ui-kit/button";
import { DashboardFsNode } from "../../models/DashboardFsNode";
import { DashboardFsNodeList } from "../../services/DashboardFsNodeList";
import { Spinner } from "@polyfile/core/ui-kit/spinner";
import { RemoveFsNodeModalComponent, sendRemoveFsNodesRequest } from "../RemoveFsNodeModal";

const NODE_A = "11111111-1111-1111-1111-111111111111";
const NODE_B = "22222222-2222-2222-2222-222222222222";

const createVnode = (removeList, permanent = false) => ({
  attrs: { modalId: ["modal"] },
  state: { removeList, error: null, permanent, loading: false },
});

/** Collects every vnode in a tree so component output can be inspected. */
const collectVnodes = (node, found) => {
  if (Array.isArray(node)) {
    node.forEach((child) => collectVnodes(child, found));
    return found;
  }
  if (typeof node === "object" && node !== null) {
    found.push(node);
    collectVnodes(node.children, found);
  }
  return found;
};

const findSubmitButton = (vnodes) => vnodes.find(
  (node) => node.tag === Button && node.attrs?.type === "submit",
);

describe("sendRemoveFsNodesRequest()", () => {
  beforeEach(() => {
    DashboardFsNodeList.elements = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(closeModal).mockClear();
  });

  it("deletes every selected node by its UUID", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({});
    const vnode = createVnode([
      new DashboardFsNode({ id: NODE_A, name: "a.txt" }),
      new DashboardFsNode({ id: NODE_B, name: "b.txt" }),
    ]);

    await sendRemoveFsNodesRequest(vnode);

    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledWith(`/api/v1/fs-node/${NODE_A}/`, { method: "DELETE" });
    expect(request).toHaveBeenCalledWith(`/api/v1/fs-node/${NODE_B}/`, { method: "DELETE" });
    expect(closeModal).toHaveBeenCalledWith(vnode.attrs.modalId);
  });

  it("removes the deleted nodes from the list", async () => {
    vi.spyOn(m, "request").mockResolvedValue({});
    const nodeA = new DashboardFsNode({ id: NODE_A, name: "a.txt" });
    const nodeB = new DashboardFsNode({ id: NODE_B, name: "b.txt" });
    const kept = new DashboardFsNode({ id: "33333333-3333-3333-3333-333333333333", name: "c.txt" });
    DashboardFsNodeList.elements = [nodeA, nodeB, kept];

    await sendRemoveFsNodesRequest(createVnode([nodeA]));

    expect(DashboardFsNodeList.elements).toEqual([nodeB, kept]);
  });

  it("does nothing when nothing is selected", async () => {
    const request = vi.spyOn(m, "request");

    await sendRemoveFsNodesRequest(createVnode([]));

    expect(request).not.toHaveBeenCalled();
    expect(closeModal).not.toHaveBeenCalled();
  });

  it("shows the error when a delete request fails", async () => {
    const error = { code: 404, response: { detail: "Not found." } };
    vi.spyOn(m, "request").mockRejectedValue(error);
    const vnode = createVnode([new DashboardFsNode({ id: NODE_A, name: "a.txt" })]);

    await sendRemoveFsNodesRequest(vnode);

    expect(vnode.state.error).toBe(error);
    expect(closeModal).not.toHaveBeenCalled();
  });

  it("keeps only the failed entries when a delete partially fails", async () => {
    const nodeA = new DashboardFsNode({ id: NODE_A, name: "a.txt" });
    const nodeB = new DashboardFsNode({ id: NODE_B, name: "b.txt" });
    // The first request succeeds and the second one is rejected.
    vi.spyOn(m, "request")
      .mockResolvedValueOnce({})
      .mockRejectedValue(new Error("Not found"));

    const vnode = createVnode([nodeA, nodeB]);

    await sendRemoveFsNodesRequest(vnode);

    // A retry would only resend what is left, not the entry already removed.
    expect(vnode.state.removeList).toEqual([nodeB]);
    expect(closeModal).not.toHaveBeenCalled();
  });

  it("moves nodes to the Trash by default", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({});
    const vnode = createVnode([new DashboardFsNode({ id: NODE_A, name: "a.txt" })]);

    await sendRemoveFsNodesRequest(vnode);

    expect(request).toHaveBeenCalledWith(`/api/v1/fs-node/${NODE_A}/`, { method: "DELETE" });
  });

  it("deletes permanently when the bypass flag is set", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({});
    const vnode = createVnode([new DashboardFsNode({ id: NODE_A, name: "a.txt" })], true);

    await sendRemoveFsNodesRequest(vnode);

    expect(request).toHaveBeenCalledWith(`/api/v1/fs-node/${NODE_A}/`, {
      method: "DELETE",
      params: { permanent: "true" },
    });
  });
});

describe("RemoveFsNodeModalComponent.oninit", () => {
  beforeEach(() => {
    DashboardFsNodeList.elements = [];
  });

  it("pre-checks the permanent checkbox when opened with permanent", () => {
    const vnode = { attrs: { permanent: true }, state: {} };

    RemoveFsNodeModalComponent.oninit(vnode);

    expect(vnode.state.permanent).toBe(true);
  });

  it("defaults the permanent checkbox to unchecked", () => {
    const vnode = { attrs: {}, state: {} };

    RemoveFsNodeModalComponent.oninit(vnode);

    expect(vnode.state.permanent).toBe(false);
  });
});

describe("sendRemoveFsNodesRequest() loading state", () => {
  beforeEach(() => {
    DashboardFsNodeList.elements = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(closeModal).mockClear();
  });

  it("marks the modal as loading while requests are in flight", async () => {
    const resolveRequests = [];
    vi.spyOn(m, "request").mockImplementation(
      () => new Promise((resolve) => { resolveRequests.push(resolve); }),
    );
    const vnode = createVnode([new DashboardFsNode({ id: NODE_A, name: "a.txt" })]);

    sendRemoveFsNodesRequest(vnode);
    expect(vnode.state.loading).toBe(true);

    // Settle the in-flight request and confirm loading is cleared afterwards.
    resolveRequests.forEach((resolve) => resolve({}));
    await vi.waitFor(() => { expect(vnode.state.loading).toBe(false); });
    expect(closeModal).toHaveBeenCalledWith(vnode.attrs.modalId);
  });

  it("stays idle when nothing is selected", async () => {
    const request = vi.spyOn(m, "request");
    const vnode = createVnode([]);

    await sendRemoveFsNodesRequest(vnode);

    expect(request).not.toHaveBeenCalled();
    expect(vnode.state.loading).toBe(false);
  });
});

describe("RemoveFsNodeModalComponent view", () => {
  const buildViewVnode = (loading) => ({
    attrs: { modalId: ["modal"] },
    state: {
      removeList: [new DashboardFsNode({ id: NODE_A, name: "a.txt" })],
      error: null,
      permanent: false,
      loading,
    },
  });

  it("disables the submit button and shows a spinner while loading", () => {
    const vnodes = collectVnodes(RemoveFsNodeModalComponent.view(buildViewVnode(true)), []);
    const submit = findSubmitButton(vnodes);

    expect(submit).toBeDefined();
    expect(submit.attrs.disabled).toBe(true);
    expect(vnodes.some((node) => node.tag === Spinner)).toBe(true);
    // Convention (AGENTS.md §7): spinner comes first, then the label.
    expect(submit.children[0].tag).toBe(Spinner);
    expect(submit.children[1]).toBe("Move to Trash");
  });

  it("keeps the button enabled and hides the spinner otherwise", () => {
    const vnodes = collectVnodes(RemoveFsNodeModalComponent.view(buildViewVnode(false)), []);
    const submit = findSubmitButton(vnodes);

    expect(submit).toBeDefined();
    expect(submit.attrs.disabled).toBe(false);
    expect(vnodes.some((node) => node.tag === Spinner)).toBe(false);
  });
});
