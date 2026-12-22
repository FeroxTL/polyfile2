import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@polyfile/core/ui-kit/modal", () => ({
  Modal: { modalHeader: {} },
  closeModal: vi.fn(),
  showModal: vi.fn(),
}));
vi.mock("@polyfile/core/ui-kit/button", () => ({
  default: {
    view(vnode) {
      return vnode.children;
    },
  },
}));
vi.mock("../../utils/navigateToFsNode", () => ({
  navigateToFsNode: vi.fn(),
}));

import { closeModal } from "@polyfile/core/ui-kit/modal";
import { navigateToFsNode } from "../../utils/navigateToFsNode";
import { RestoreMonitorModal } from "../RestoreMonitorModal";

const ENTRY_A = { id: "11111111-1111-1111-1111-111111111111", name: "a.txt", type: "file" };
const ENTRY_B = { id: "22222222-2222-2222-2222-222222222222", name: "b.txt", type: "file" };
const NODE_A = { id: ENTRY_A.id, name: ENTRY_A.name, type: ENTRY_A.type };
const NODE_B = { id: ENTRY_B.id, name: ENTRY_B.name, type: ENTRY_B.type };
const NODE_A_RENAMED = { id: ENTRY_A.id, name: "a (1).txt", type: ENTRY_A.type };

const createService = () => ({
  restore: vi.fn(),
});

const createVnode = (service, entries = [ENTRY_A]) => ({
  attrs: { modalId: ["modal"], service, entries },
  state: {},
});

const init = (vnode) => {
  RestoreMonitorModal.oninit(vnode);
  return vnode;
};

const statusOf = (vnode, index) => vnode.state.jobs[index].status;

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(closeModal).mockClear();
  vi.mocked(navigateToFsNode).mockClear();
});

describe("RestoreMonitorModal.run()", () => {
  it("restores every entry and reports completion", async () => {
    const service = createService();
    service.restore.mockResolvedValue({ node: NODE_A, notices: [], restored_entries: [] });
    const vnode = init(createVnode(service, [ENTRY_A, ENTRY_B]));

    await RestoreMonitorModal.run(vnode);

    expect(service.restore).toHaveBeenCalledTimes(2);
    expect(statusOf(vnode, 0)).toBe("done");
    expect(statusOf(vnode, 1)).toBe("done");
    expect(vnode.state.jobs[0].result).toEqual(NODE_A);
    expect(RestoreMonitorModal.isFinished(vnode)).toBe(true);
  });

  it("stops at a name conflict and waits for the user", async () => {
    const service = createService();
    const conflict = new Error("exists");
    conflict.response = { error_id: "FsNodeExistsError" };
    service.restore.mockRejectedValueOnce(conflict).mockResolvedValueOnce({});
    const vnode = init(createVnode(service, [ENTRY_A, ENTRY_B]));

    await RestoreMonitorModal.run(vnode);

    expect(statusOf(vnode, 0)).toBe("conflict");
    expect(statusOf(vnode, 1)).toBe("pending");
    expect(RestoreMonitorModal.isFinished(vnode)).toBe(false);
  });

  it("marks non-conflict failures as errors and continues", async () => {
    const service = createService();
    service.restore.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce({
      node: NODE_B, notices: [], restored_entries: [],
    });
    const vnode = init(createVnode(service, [ENTRY_A, ENTRY_B]));

    await RestoreMonitorModal.run(vnode);

    expect(statusOf(vnode, 0)).toBe("error");
    expect(statusOf(vnode, 1)).toBe("done");
    expect(vnode.state.jobs[0].result).toBeNull();
    expect(vnode.state.jobs[1].result).toEqual(NODE_B);
  });

  it("collects implicit restores and notices", async () => {
    const service = createService();
    service.restore.mockResolvedValue({
      node: NODE_A,
      notices: [{ type: "merged", name: "docs" }],
      restored_entries: [{ id: "parent", name: "docs", type: "directory" }],
    });
    const vnode = init(createVnode(service));

    await RestoreMonitorModal.run(vnode);

    expect(vnode.state.notices).toEqual([{ type: "merged", name: "docs" }]);
    expect(vnode.state.implicit).toEqual([{ id: "parent", name: "docs", type: "directory" }]);
  });
});

describe("RestoreMonitorModal conflict resolution", () => {
  it("retries with rename when 'Keep both' is chosen", async () => {
    const service = createService();
    const conflict = new Error("exists");
    conflict.response = { error_id: "FsNodeExistsError" };
    service.restore.mockRejectedValueOnce(conflict).mockResolvedValueOnce({
      node: NODE_A_RENAMED, notices: [], restored_entries: [],
    });
    const vnode = init(createVnode(service));

    await RestoreMonitorModal.run(vnode);
    await RestoreMonitorModal.resolveConflict(vnode, "rename");

    expect(service.restore).toHaveBeenLastCalledWith(ENTRY_A.id, "rename");
    expect(statusOf(vnode, 0)).toBe("done");
    expect(vnode.state.jobs[0].result).toEqual(NODE_A_RENAMED);
  });

  it("marks the entry skipped when the user skips it", async () => {
    const service = createService();
    const conflict = new Error("exists");
    conflict.response = { error_id: "FsNodeExistsError" };
    service.restore.mockRejectedValueOnce(conflict).mockResolvedValueOnce({});
    const vnode = init(createVnode(service));

    await RestoreMonitorModal.run(vnode);
    await RestoreMonitorModal.resolveConflict(vnode, "skip");

    expect(statusOf(vnode, 0)).toBe("skipped");
    expect(RestoreMonitorModal.isFinished(vnode)).toBe(true);
  });
});

describe("RestoreMonitorModal.stop()", () => {
  it("prevents further processing", async () => {
    const service = createService();
    const vnode = init(createVnode(service, [ENTRY_A]));
    RestoreMonitorModal.stop(vnode);

    await RestoreMonitorModal.run(vnode);

    expect(service.restore).not.toHaveBeenCalled();
  });

  it("aborts the remaining entries when stop() is pressed mid-flight", async () => {
    const service = createService();
    let resolveFirst = null;
    service.restore.mockReturnValueOnce(
      new Promise((resolve) => { resolveFirst = resolve; }),
    );
    const vnode = init(createVnode(service, [ENTRY_A, ENTRY_B]));

    // The run() call hits the first service.restore synchronously.
    const running = RestoreMonitorModal.run(vnode);
    expect(service.restore).toHaveBeenCalledTimes(1);

    RestoreMonitorModal.stop(vnode);
    resolveFirst({ node: NODE_A, notices: [], restored_entries: [] });
    await running;

    expect(service.restore).toHaveBeenCalledTimes(1);
    expect(statusOf(vnode, 0)).toBe("done");
    expect(statusOf(vnode, 1)).toBe("pending");
  });
});

describe("RestoreMonitorModal clickable entries", () => {
  it("renders a done entry as a clickable link", () => {
    const vnode = init(createVnode(createService()));
    vnode.state.jobs[0].status = "done";
    vnode.state.jobs[0].result = NODE_A;

    const row = RestoreMonitorModal.renderJob(vnode, vnode.state.jobs[0]);

    expect(row.tag).toBe("a");
    expect(row.attrs.href).toBe("#");
    expect(typeof row.attrs.onclick).toBe("function");
  });

  it("does not render a clickable link for non-done statuses", () => {
    const vnode = init(createVnode(createService()));
    ["pending", "restoring", "error", "skipped"].forEach((status) => {
      vnode.state.jobs[0].status = status;
      vnode.state.jobs[0].result = null;

      const row = RestoreMonitorModal.renderJob(vnode, vnode.state.jobs[0]);

      expect(row.tag).toBe("li");
    });
  });

  it("navigates and closes the modal when a done entry is clicked", async () => {
    vi.mocked(navigateToFsNode).mockResolvedValue(true);
    const vnode = init(createVnode(createService()));
    vnode.state.jobs[0].status = "done";
    vnode.state.jobs[0].result = NODE_A;

    const row = RestoreMonitorModal.renderJob(vnode, vnode.state.jobs[0]);
    const event = { preventDefault: vi.fn() };
    await row.attrs.onclick(event);

    expect(event.preventDefault).toHaveBeenCalled();
    expect(navigateToFsNode).toHaveBeenCalledWith(NODE_A);
    expect(closeModal).toHaveBeenCalledWith(vnode.attrs.modalId);
  });

  it("keeps the modal open when navigation fails", async () => {
    vi.mocked(navigateToFsNode).mockResolvedValue(false);
    const vnode = init(createVnode(createService()));
    vnode.state.jobs[0].status = "done";
    vnode.state.jobs[0].result = NODE_A;

    const row = RestoreMonitorModal.renderJob(vnode, vnode.state.jobs[0]);
    await row.attrs.onclick({ preventDefault: vi.fn() });

    expect(navigateToFsNode).toHaveBeenCalledWith(NODE_A);
    expect(closeModal).not.toHaveBeenCalled();
  });

  it("renders implicit restored entries as clickable links", () => {
    const vnode = init(createVnode(createService()));
    const entry = { id: "parent", name: "docs", type: "directory" };

    const [prefix, link] = RestoreMonitorModal.renderImplicitEntry(vnode, entry, 0, [entry]);

    expect(prefix).toBe("Also restored: ");
    expect(link.tag).toBe("a");
    expect(link.children[0].children).toBe("docs");
    expect(typeof link.attrs.onclick).toBe("function");
  });
});
