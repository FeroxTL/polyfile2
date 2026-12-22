import { describe, expect, it, vi } from "vitest";
import stream from "mithril/stream";

vi.mock("@polyfile/core/ui-kit/modal", () => ({
  // The view tests walk the vnode tree, so only the components referenced
  // while building it need to exist; rendering is not exercised here.
  Modal: { view: (vnode) => vnode.children, modalHeader: { view: () => null } },
  closeModal: vi.fn(),
  showModal: vi.fn(),
}));

import { DashboardFsNode } from "../../models/DashboardFsNode";
import { RenameFsNodeModal } from "../RenameFsNodeModal";
import { Spinner } from "@polyfile/core/ui-kit/spinner";

const makeNode = (name) => new DashboardFsNode({
  id: "11111111-1111-1111-1111-111111111111",
  name,
});

describe("RenameFsNodeModal view", () => {
  const makeViewVnode = (loading) => ({
    attrs: { modalId: ["modal"], fsNode: makeNode("old.txt") },
    state: {
      fsNode: makeNode("old.txt"),
      valueStream: stream("new.txt"),
      fieldErrors: [],
      error: null,
      loading,
    },
  });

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

  it("disables the button and shows a spinner first while loading", () => {
    const submit = findSubmitButton(RenameFsNodeModal.view(makeViewVnode(true)));

    expect(submit).toBeDefined();
    expect(submit.attrs.disabled).toBe(true);
    expect(submit.children[0].tag).toBe(Spinner);
    expect(submit.children).toContain("Rename");
  });

  it("keeps the button enabled and hides the spinner otherwise", () => {
    const submit = findSubmitButton(RenameFsNodeModal.view(makeViewVnode(false)));

    expect(submit.attrs.disabled).toBe(false);
    expect(submit.children).toContain("Rename");
    expect(submit.children.some((child) => child?.tag === Spinner)).toBe(false);
  });
});

