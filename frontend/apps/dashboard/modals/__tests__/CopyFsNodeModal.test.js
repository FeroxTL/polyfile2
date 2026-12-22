// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polyfile/core/ui-kit/modal", () => ({
  // The full view is rendered in these tests: Modal and its header are
  // pass-through components.
  Modal: {
    view: (vnode) => vnode.children,
    modalHeader: { view: () => null },
  },
  closeModal: vi.fn(),
  showModal: vi.fn(),
}));

vi.mock("../../services/CopyManager", () => ({
  CopyManager: { enqueue: vi.fn() },
}));

vi.mock("../UploadMonitor", () => ({
  UploadMonitorModal: { view: () => null },
  isDockedMonitorVisible: vi.fn(),
}));

import { FsNodeList } from "@polyfile/core/services/FsNodeList";
import { closeModal, showModal } from "@polyfile/core/ui-kit/modal";
import { CopyManager } from "../../services/CopyManager";
import { UploadMonitorModal, isDockedMonitorVisible } from "../UploadMonitor";
import { CopyFsNodeModal, canCopyHere, enqueueCopy } from "../CopyFsNodeModal";

const NODE = { id: "11111111-1111-1111-1111-111111111111", name: "report.txt", type: "file" };
const TARGET_ID = "44444444-4444-4444-4444-444444444444";

const makePickerList = (overrides = {}) => ({
  current: { id: TARGET_ID, name: "target" },
  ancestors: [],
  elements: [],
  error: null,
  hasMore: false,
  isLoadingMore: false,
  loadMoreError: null,
  ...overrides,
});

const createVnode = (selected = [NODE], listOverrides = {}) => {
  const vnode = {
    attrs: { modalId: ["modal"], selectedList: selected },
    state: {},
  };
  CopyFsNodeModal.oninit(vnode);
  vnode.state.fsNodeList = makePickerList(listOverrides);
  // The picker's first load is mocked out: treat the destination as loaded.
  vnode.state.loading = false;
  return vnode;
};

beforeEach(() => {
  // The picker loads the virtual root on init; keep it offline.
  vi.spyOn(FsNodeList.prototype, "load").mockResolvedValue();
  // Desktop by default: the docked monitor panel is visible.
  vi.mocked(isDockedMonitorVisible).mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(closeModal).mockClear();
  vi.mocked(showModal).mockClear();
  vi.mocked(CopyManager.enqueue).mockClear();
  vi.mocked(isDockedMonitorVisible).mockClear();
  vi.mocked(isDockedMonitorVisible).mockReturnValue(true);
});

describe("CopyFsNodeModal", () => {
  it("queues the selection for the picked directory and closes the picker", () => {
    const vnode = createVnode();

    enqueueCopy(vnode);

    expect(CopyManager.enqueue).toHaveBeenCalledWith([NODE], TARGET_ID);
    expect(closeModal).toHaveBeenCalledWith(["modal"]);
    // Desktop keeps the docked monitor: no second modal, no second backdrop.
    expect(showModal).not.toHaveBeenCalled();
  });

  it("opens the monitor modal where the docked panel is hidden", () => {
    vi.mocked(isDockedMonitorVisible).mockReturnValue(false);
    const vnode = createVnode();

    enqueueCopy(vnode);

    expect(CopyManager.enqueue).toHaveBeenCalledWith([NODE], TARGET_ID);
    expect(showModal).toHaveBeenCalledWith(UploadMonitorModal, {
      manager: CopyManager,
    });
  });

  it("queues into the virtual root when no directory was picked", () => {
    const vnode = createVnode([NODE], { current: null });
    // The root is preselected as soon as the first load resolves.
    vnode.state.fsNodeList.current = { id: null, name: "" };

    enqueueCopy(vnode);

    expect(CopyManager.enqueue).toHaveBeenCalledWith([NODE], null);
  });

  it("does nothing while the destination is still loading", () => {
    const vnode = createVnode();
    vnode.state.loading = true;

    enqueueCopy(vnode);

    expect(CopyManager.enqueue).not.toHaveBeenCalled();
    expect(closeModal).not.toHaveBeenCalled();
  });

  it("canCopyHere requires a loaded destination and a selection", () => {
    expect(canCopyHere(createVnode())).toBe(true);

    expect(canCopyHere(createVnode([]))).toBe(false);

    const loading = createVnode();
    loading.state.loading = true;
    expect(canCopyHere(loading)).toBe(false);

    const noDestination = createVnode([NODE], { current: null });
    expect(canCopyHere(noDestination)).toBe(false);
  });

  it("labels single and multiple selections", () => {
    const single = JSON.stringify(CopyFsNodeModal.view(createVnode()));
    expect(single).toContain("Copy");
    expect(single).toContain("report.txt");

    const multiple = JSON.stringify(CopyFsNodeModal.view(createVnode([
      NODE,
      { id: "22222222-2222-2222-2222-222222222222", name: "b.txt", type: "file" },
    ])));
    expect(multiple).toContain("Copy 2 items");
  });

  it("submits the form through enqueueCopy", () => {
    const vnode = createVnode();
    const tree = CopyFsNodeModal.view(vnode);
    const [dialog] = tree.children;
    const [content] = dialog.children;
    const [, form] = content.children;
    const event = { preventDefault: vi.fn() };

    form.attrs.onsubmit(event);

    expect(event.preventDefault).toHaveBeenCalled();
    expect(CopyManager.enqueue).toHaveBeenCalledWith([NODE], TARGET_ID);
  });

  it("marks read-only shared folders as disabled destinations", () => {
    const vnode = createVnode([NODE], {
      elements: [
        { id: "1", name: "own", type: "directory" },
        {
          id: "2", name: "S", type: "symlink",
          access: { can_write: false },
        },
        {
          id: "3", name: "E", type: "symlink",
          access: { can_write: true },
        },
      ],
    });
    const body = JSON.stringify(CopyFsNodeModal.view(vnode));

    // Both symlinks render; only the view-only one carries the hint.
    expect(body).toContain("This folder is read-only");
    expect((body.match(/fa-lock/gu) || []).length).toBe(2);
  });

  it("does not offer the selection itself as a destination", () => {
    const directory = { id: TARGET_ID, name: "docs", type: "directory" };
    const vnode = createVnode([directory], {
      elements: [directory],
      current: { id: null, name: "" },
    });
    const body = JSON.stringify(CopyFsNodeModal.view(vnode));

    expect(body).toContain("Cannot copy a directory into itself");
  });
});
