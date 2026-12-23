import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";
import stream from "mithril/stream";

vi.mock("@polyfile/core/ui-kit/modal", () => ({
  // The view tests walk the vnode tree, so only the components referenced
  // while building it need to exist; rendering is not exercised here.
  Modal: { view: () => null, modalHeader: { view: () => null } },
  closeModal: vi.fn(),
  showModal: vi.fn(),
}));

import { closeModal } from "@polyfile/core/ui-kit/modal";
import { DashboardFsNodeList } from "../../services/DashboardFsNodeList";
import { Quota } from "../../services/Quota";
import { CreateDirectoryModal, sendCreateDirectoryRequest } from "../CreateDirectoryModal";
import { Spinner } from "@polyfile/core/ui-kit/spinner";

const PARENT_ID = "11111111-1111-1111-1111-111111111111";

const createVnode = (name = "New directory", loading = false) => ({
  attrs: { modalId: ["modal"] },
  state: { error: null, loading, valueStream: stream(name), fieldErrors: [] },
});

/** Finds the submit button in a rendered vnode tree. */
const findSubmitButton = (root) => {
  const walk = (node, found) => {
    if (!node || typeof node !== "object") {
      return;
    }
    const children = Array.isArray(node.children) ? node.children : [node.children];
    for (const child of children) {
      walk(child, found);
    }
    if (node.attrs?.type === "submit") {
      found.submit = node;
    }
  };
  const found = { submit: null };
  walk(root, found);
  return found.submit;
};

describe("sendCreateDirectoryRequest()", () => {
  beforeEach(() => {
    DashboardFsNodeList.current = null;
    DashboardFsNodeList.elements = [];
    Quota.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(closeModal).mockClear();
    Quota.reset();
  });

  it("creates a directory by parent id and name", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({
      id: "22222222-2222-2222-2222-222222222222",
      parent_id: PARENT_ID,
      name: "New directory",
      type: "directory",
    });
    DashboardFsNodeList.current = { id: PARENT_ID };

    await sendCreateDirectoryRequest(createVnode());

    expect(request).toHaveBeenCalledWith("/api/v1/fs-node/mkdir", {
      method: "POST",
      body: { parent_id: PARENT_ID, name: "New directory" },
    });
    expect(closeModal).toHaveBeenCalled();
    expect(DashboardFsNodeList.elements).toHaveLength(1);
    expect(DashboardFsNodeList.elements[0].id).toBe("22222222-2222-2222-2222-222222222222");
  });

  it("creates a directory in the virtual root when there is no current id", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({
      id: "22222222-2222-2222-2222-222222222222",
      parent_id: null,
      name: "New directory",
      type: "directory",
    });
    DashboardFsNodeList.current = { id: null };

    await sendCreateDirectoryRequest(createVnode());

    expect(request).toHaveBeenCalledWith("/api/v1/fs-node/mkdir", {
      method: "POST",
      body: { parent_id: null, name: "New directory" },
    });
  });

  it("keeps the modal open and shows the error on failure", async () => {
    vi.spyOn(m, "request").mockRejectedValue({
      code: 400,
      response: { detail: { name: ["Name contains reserved characters"] } },
    });

    const vnode = createVnode();
    await sendCreateDirectoryRequest(vnode);

    expect(closeModal).not.toHaveBeenCalled();
    expect(vnode.state.fieldErrors.length).toBeGreaterThan(0);
  });

  it("refreshes the quota on a quota rejection", async () => {
    vi.spyOn(m, "request").mockRejectedValue({
      code: 507,
      response: { detail: "Insufficient storage" },
    });
    const refreshSpy = vi.spyOn(Quota, "refresh").mockResolvedValue({ enabled: true, limits: [] });

    const vnode = createVnode();
    await sendCreateDirectoryRequest(vnode);

    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(closeModal).not.toHaveBeenCalled();
  });

  it("marks the modal as loading while the request is in flight", async () => {
    const deferred = {};
    vi.spyOn(m, "request").mockImplementation(
      () => new Promise((resolve) => { deferred.resolve = resolve; }),
    );
    const vnode = createVnode();

    sendCreateDirectoryRequest(vnode);
    expect(vnode.state.loading).toBe(true);

    deferred.resolve({
      id: "22222222-2222-2222-2222-222222222222", parent_id: null, name: "New directory", type: "directory"
    });
    await vi.waitFor(() => { expect(vnode.state.loading).toBe(false); });
    expect(closeModal).toHaveBeenCalledWith(vnode.attrs.modalId);
  });
});

describe("CreateDirectoryModal view", () => {
  it("disables the button and shows a spinner first while loading", () => {
    const submit = findSubmitButton(CreateDirectoryModal.view(createVnode("New directory", true)));

    expect(submit).toBeDefined();
    expect(submit.attrs.disabled).toBe(true);
    expect(submit.children[0].tag).toBe(Spinner);
    expect(submit.children).toContain("Create");
  });

  it("keeps the button enabled and hides the spinner otherwise", () => {
    const submit = findSubmitButton(CreateDirectoryModal.view(createVnode()));

    expect(submit).toBeDefined();
    expect(submit.attrs.disabled).toBe(false);
    expect(submit.children).toContain("Create");
    expect(submit.children.some((child) => child?.tag === Spinner)).toBe(false);
  });
});
