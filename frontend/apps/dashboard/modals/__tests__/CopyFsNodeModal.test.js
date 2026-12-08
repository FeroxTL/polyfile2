import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../bootstrap/modal", () => ({
  // The full view is rendered in these tests: Modal and its header are
  // pass-through components.
  Modal: {
    view: (vnode) => vnode.children,
    modalHeader: { view: () => null },
  },
  closeModal: vi.fn(),
  showModal: vi.fn(),
}));
vi.mock("../../services/DashboardFsNodeList", () => ({
  DashboardFsNodeList: {
    elements: [],
    copyFsNode: vi.fn(),
  },
}));

import { closeModal } from "../../bootstrap/modal";
import { DashboardFsNodeList } from "../../services/DashboardFsNodeList";
import { CopyFsNodeModal, sendCopyFsNodeRequest } from "../CopyFsNodeModal";

const NODE = { id: "11111111-1111-1111-1111-111111111111", name: "report.txt", type: "file" };

const createVnode = (fsNode = NODE) => {
  const vnode = {
    attrs: { modalId: ["modal"] },
    state: {},
  };
  CopyFsNodeModal.oninit({ ...vnode, attrs: { ...vnode.attrs, fsNode } });
  vnode.state.fsNode = fsNode;
  return vnode;
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(closeModal).mockClear();
  vi.mocked(DashboardFsNodeList.copyFsNode).mockClear();
});

describe("CopyFsNodeModal", () => {
  it("copies the node into the user's root and closes", async () => {
    DashboardFsNodeList.copyFsNode.mockResolvedValue({ id: "copy-id" });
    const vnode = createVnode();

    sendCopyFsNodeRequest(vnode);

    await vi.waitFor(() => {
      expect(closeModal).toHaveBeenCalledWith(["modal"]);
    });
    expect(DashboardFsNodeList.copyFsNode).toHaveBeenCalledWith(NODE);
    expect(vnode.state.error).toBeNull();
  });

  it("keeps the modal open and shows the error on failure", async () => {
    DashboardFsNodeList.copyFsNode.mockRejectedValue({
      response: { detail: "Item quota exceeded" },
    });
    const vnode = createVnode();

    sendCopyFsNodeRequest(vnode);

    await vi.waitFor(() => {
      expect(vnode.state.error).toBeDefined();
    });
    expect(closeModal).not.toHaveBeenCalled();
    expect(
      JSON.stringify(CopyFsNodeModal.view(vnode)),
    ).toContain("Item quota exceeded");
  });

  it("describes the copy in the body", () => {
    const body = JSON.stringify(CopyFsNodeModal.view(createVnode()));

    expect(body).toContain("placed in your root directory");
    expect(body).toContain("report.txt");
  });
});
