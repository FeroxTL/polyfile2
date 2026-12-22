import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@polyfile/core/ui-kit/modal", () => ({
  // The view tests walk the vnode tree, so only the components referenced
  // while building it need to exist; rendering is not exercised here.
  Modal: { view: (vnode) => vnode.children, modalHeader: { view: () => null } },
  closeModal: vi.fn(),
  showModal: vi.fn(),
}));

import { closeModal } from "@polyfile/core/ui-kit/modal";
import { Spinner } from "@polyfile/core/ui-kit/spinner";
import { TrashConfirmModal } from "../TrashConfirmModal";

const createVnode = (loading = false) => ({
  attrs: { modalId: ["modal"] },
  state: { loading, error: null },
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

describe("TrashConfirmModal.confirm()", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(closeModal).mockClear();
  });

  it("marks loading while confirmation is pending and clears it afterwards", async () => {
    const deferred = {};
    const onConfirm = vi.fn().mockImplementation(
      () => new Promise((resolve) => { deferred.resolve = resolve; }),
    );
    const vnode = createVnode();
    vnode.attrs.onConfirm = onConfirm;

    TrashConfirmModal.confirm(vnode);

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(vnode.state.loading).toBe(true);

    deferred.resolve();
    await vi.waitFor(() => {
      expect(closeModal).toHaveBeenCalledWith(["modal"]);
    });
    expect(vnode.state.loading).toBe(false);
  });

  it("shows an error and keeps the modal open when confirmation fails", async () => {
    const onConfirm = vi.fn().mockRejectedValue({ response: { detail: "Node not found." } });
    const vnode = createVnode();
    vnode.attrs.onConfirm = onConfirm;

    TrashConfirmModal.confirm(vnode);

    await vi.waitFor(() => {
      expect(vnode.state.error).toBe("Node not found.");
    });
    expect(closeModal).not.toHaveBeenCalled();
    expect(vnode.state.loading).toBe(false);
  });

  it("ignores clicks while a delete request is running", () => {
    const onConfirm = vi.fn();
    const vnode = createVnode(true);
    vnode.attrs.onConfirm = onConfirm;

    TrashConfirmModal.confirm(vnode);

    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe("TrashConfirmModal view", () => {
  it("disables the button and shows a spinner first while loading", () => {
    const submit = findSubmitButton(TrashConfirmModal.view(createVnode(true)));

    expect(submit).toBeDefined();
    expect(submit.attrs.disabled).toBe(true);
    expect(submit.children[0].tag).toBe(Spinner);
    expect(submit.children).toContain("Delete permanently");
  });

  it("keeps the button enabled and hides the spinner otherwise", () => {
    const submit = findSubmitButton(TrashConfirmModal.view(createVnode()));

    expect(submit.attrs.disabled).toBe(false);
    expect(submit.children).toContain("Delete permanently");
    expect(submit.children.some((child) => child?.tag === Spinner)).toBe(false);
  });
});
