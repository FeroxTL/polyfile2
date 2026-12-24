// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

vi.mock("@polyfile/core/ui-kit/modal", () => ({
  Modal: {
    view: (vnode) => vnode.children,
    modalHeader: { view: () => null },
  },
  closeModal: vi.fn(),
  showModal: vi.fn(),
}));

vi.mock("../../services/MoveManager", () => ({
  MoveManager: { enqueue: vi.fn() },
}));

vi.mock("../UploadMonitor", () => ({
  UploadMonitorModal: { view: () => null },
  isDockedMonitorVisible: vi.fn(() => true),
}));

import { FsNodeList } from "@polyfile/core/services/FsNodeList";
import { closeModal, showModal } from "@polyfile/core/ui-kit/modal";
import { DashboardFsNode } from "../../models/DashboardFsNode";
import { MoveManager } from "../../services/MoveManager";
import { isDockedMonitorVisible } from "../UploadMonitor";
import {
  MoveFsNodeModal,
  canAutoLoadDirectories,
  canMoveHere,
  enqueueMove,
  getBreadcrumbItems,
  getDirectories,
  loadDirectory,
  loadMoreDirectories,
} from "../MoveFsNodeModal";
import { renderBreadcrumbs } from "../destinationPicker";

const NODE_ID = "11111111-1111-1111-1111-111111111111";
const CURRENT_ID = "22222222-2222-2222-2222-222222222222";
const TARGET_ID = "44444444-4444-4444-4444-444444444444";

const makeNode = (overrides = {}) => new DashboardFsNode({
  id: NODE_ID,
  parent_id: CURRENT_ID,
  name: "file.txt",
  type: "file",
  ...overrides,
});

const makeList = (overrides = {}) => {
  const list = new FsNodeList(DashboardFsNode);
  Object.assign(list, overrides);
  return list;
};

const createVnode = (
  selectedNodes = [makeNode()],
  fsNodeList = makeList({ current: { id: TARGET_ID, name: "target" } }),
) => ({
  attrs: { modalId: ["modal"], selectedList: selectedNodes },
  state: {
    selectedNodes,
    fsNodeList,
    loading: false,
    error: null,
  },
});

beforeEach(() => {
  vi.spyOn(FsNodeList.prototype, "load").mockResolvedValue();
  // Redraw scheduling is only meaningful for a mounted Mithril app.
  vi.spyOn(m, "redraw").mockImplementation(() => null);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(closeModal).mockClear();
  vi.mocked(showModal).mockClear();
  vi.mocked(MoveManager.enqueue).mockClear();
  vi.mocked(isDockedMonitorVisible).mockClear();
  vi.mocked(isDockedMonitorVisible).mockReturnValue(true);
});

describe("MoveFsNodeModal.oninit()", () => {
  it("uses the passed selection and loads the virtual root", async () => {
    const load = vi.spyOn(FsNodeList.prototype, "load").mockResolvedValue();
    const nodes = [makeNode()];
    const vnode = { attrs: { selectedList: nodes }, state: {} };

    MoveFsNodeModal.oninit(vnode);

    expect(vnode.state.selectedNodes).toBe(nodes);
    expect(vnode.state.fsNodeList).toBeInstanceOf(FsNodeList);
    expect(load).toHaveBeenCalledWith("/api/v1/fs-node/", { path: "/" });
    await vi.waitFor(() => expect(vnode.state.loading).toBe(false));
  });
});

describe("loadDirectory()", () => {
  it("loads the virtual root", async () => {
    const load = vi.spyOn(FsNodeList.prototype, "load").mockResolvedValue();
    const vnode = createVnode();

    const request = loadDirectory(vnode, null);
    expect(vnode.state.loading).toBe(true);

    await request;

    expect(load).toHaveBeenCalledWith("/api/v1/fs-node/", { path: "/" });
    expect(vnode.state.loading).toBe(false);
    expect(vnode.state.error).toBeNull();
  });

  it("loads a directory by UUID", async () => {
    const load = vi.spyOn(FsNodeList.prototype, "load").mockResolvedValue();
    const vnode = createVnode();

    await loadDirectory(vnode, TARGET_ID);

    expect(load).toHaveBeenCalledWith(
      `/api/v1/fs-node/${TARGET_ID}/`,
      {},
    );
  });

  it("surfaces the list error", async () => {
    const error = { code: 404 };
    const vnode = createVnode();
    vi.spyOn(FsNodeList.prototype, "load").mockImplementation(() => {
      vnode.state.fsNodeList.error = error;
      return Promise.resolve();
    });

    await loadDirectory(vnode, null);

    expect(vnode.state.error).toBe(error);
    expect(vnode.state.loading).toBe(false);
  });
});

describe("loadMoreDirectories()", () => {
  const makePagedList = (overrides = {}) => ({
    elements: [{ id: "1", name: "docs", type: "directory" }],
    hasMore: true,
    isLoadingMore: false,
    loadMoreError: null,
    loadMore: vi.fn().mockResolvedValue(),
    ...overrides,
  });

  it("appends the next page of directories", async () => {
    const fsNodeList = makePagedList();
    const vnode = createVnode([makeNode()], fsNodeList);

    await loadMoreDirectories(vnode);

    expect(fsNodeList.loadMore).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the listing is complete", async () => {
    const fsNodeList = makePagedList({ hasMore: false });
    const vnode = createVnode([makeNode()], fsNodeList);

    await loadMoreDirectories(vnode);

    expect(fsNodeList.loadMore).not.toHaveBeenCalled();
  });

  it("guards against parallel page requests", async () => {
    const fsNodeList = makePagedList({ isLoadingMore: true });
    const vnode = createVnode([makeNode()], fsNodeList);

    await loadMoreDirectories(vnode);

    expect(fsNodeList.loadMore).not.toHaveBeenCalled();
  });
});

describe("canAutoLoadDirectories()", () => {
  const makePagedList = (overrides = {}) => ({
    elements: [{ id: "1", name: "docs", type: "directory" }],
    hasMore: true,
    isLoadingMore: false,
    loadMoreError: null,
    ...overrides,
  });

  it("allows loading while more pages exist below the cap", () => {
    expect(canAutoLoadDirectories(makePagedList())).toBe(true);
  });

  it("stops on the last page, in-flight request, failure or cap", () => {
    expect(canAutoLoadDirectories(makePagedList({ hasMore: false }))).toBe(false);
    expect(canAutoLoadDirectories(makePagedList({ isLoadingMore: true }))).toBe(false);
    expect(canAutoLoadDirectories(makePagedList({ loadMoreError: { code: 500 } }))).toBe(false);
    expect(canAutoLoadDirectories(makePagedList({
      elements: Array.from({ length: 2000 }, (_, index) => ({
        id: String(index),
        name: `${index}`,
        type: "directory",
      })),
    }))).toBe(false);
  });
});

describe("getDirectories()", () => {
  it("keeps only directory children", () => {
    const list = makeList({
      elements: [
        { id: "1", name: "docs", type: "directory" },
        { id: "2", name: "file.txt", type: "file" },
        { id: "3", name: "photos", type: "directory" },
      ],
    });

    expect(getDirectories(list).map((node) => node.name)).toEqual([
      "docs",
      "photos",
    ]);
  });

  it("offers shared folder links as move destinations", () => {
    const list = makeList({
      elements: [
        { id: "1", name: "docs", type: "directory" },
        { id: "2", name: "S", type: "symlink" },
        { id: "3", name: "file.txt", type: "file" },
      ],
    });

    expect(getDirectories(list).map((node) => node.name)).toEqual([
      "docs",
      "S",
    ]);
  });
});

describe("getBreadcrumbItems()", () => {
  it("marks the virtual root active at the root", () => {
    const list = makeList({
      current: { id: null, name: "" },
      ancestors: [],
    });

    expect(getBreadcrumbItems(list)).toEqual([
      { id: null, name: "Files", active: true },
    ]);
  });

  it("lists ancestors and marks the current directory active", () => {
    const list = makeList({
      current: { id: TARGET_ID, name: "sub" },
      ancestors: [{ id: CURRENT_ID, name: "root" }],
    });

    expect(getBreadcrumbItems(list)).toEqual([
      { id: null, name: "Files", active: false },
      { id: CURRENT_ID, name: "root", active: false },
      { id: TARGET_ID, name: "sub", active: true },
    ]);
  });
});

describe("renderBreadcrumbs()", () => {
  it("carries the full directory name in each crumb's title", () => {
    const vnode = createVnode(
      [],
      makeList({
        current: { id: TARGET_ID, name: "sub" },
        ancestors: [{ id: TARGET_ID, name: "sub" }],
      }),
    );

    expect(JSON.stringify(renderBreadcrumbs(vnode))).toContain('"title":"sub"');
  });
});

describe("canMoveHere()", () => {
  it("requires a loaded destination that differs from the parent", () => {
    const vnode = createVnode();

    expect(canMoveHere(vnode)).toBe(true);
  });

  it("rejects the current parent", () => {
    const vnode = createVnode([makeNode({ parent_id: TARGET_ID })]);

    expect(canMoveHere(vnode)).toBe(false);
  });

  it("rejects moving a directory into itself", () => {
    const node = makeNode({ id: TARGET_ID, type: "directory" });
    const vnode = createVnode([node], makeList({
      current: { id: TARGET_ID, name: "target" },
    }));

    expect(canMoveHere(vnode)).toBe(false);
  });

  it("allows a mixed selection when at least one node would move", () => {
    const nodes = [
      makeNode({ id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", parent_id: TARGET_ID }),
      makeNode(),
    ];

    expect(canMoveHere(createVnode(nodes))).toBe(true);
  });

  it("rejects while loading or without a loaded destination", () => {
    const loadingVnode = createVnode();
    loadingVnode.state.loading = true;
    const emptyVnode = createVnode([makeNode()], makeList());

    expect(canMoveHere(loadingVnode)).toBe(false);
    expect(canMoveHere(emptyVnode)).toBe(false);
  });
});

describe("enqueueMove()", () => {
  it("queues the selection and closes the picker on desktop", () => {
    const nodes = [makeNode()];
    const vnode = createVnode(nodes);

    enqueueMove(vnode);

    expect(MoveManager.enqueue).toHaveBeenCalledWith(nodes, TARGET_ID);
    expect(closeModal).toHaveBeenCalledWith(["modal"]);
    // Desktop keeps the docked monitor: no second modal, no second backdrop.
    expect(showModal).not.toHaveBeenCalled();
  });

  it("opens the monitor modal where the docked panel is hidden", () => {
    vi.mocked(isDockedMonitorVisible).mockReturnValue(false);
    const vnode = createVnode();

    enqueueMove(vnode);

    expect(showModal).toHaveBeenCalledWith(expect.anything(), {
      manager: MoveManager,
    });
  });

  it("does nothing for a no-op destination", () => {
    const vnode = createVnode([makeNode({ parent_id: TARGET_ID })]);

    enqueueMove(vnode);

    expect(MoveManager.enqueue).not.toHaveBeenCalled();
    expect(closeModal).not.toHaveBeenCalled();
  });
});