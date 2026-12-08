import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import m from "mithril";
import { DashboardFsNodeList } from "../../services/DashboardFsNodeList";
import { API_V1_FSNODE_BY_ID, FILES_DASHBOARD_URL } from "../../constants/endpoints";
import { navigateToFsNode } from "../navigateToFsNode";

beforeEach(() => {
  DashboardFsNodeList.current = null;
  DashboardFsNodeList.ancestors = [];
  DashboardFsNodeList.elements = [];
  DashboardFsNodeList.error = null;
  DashboardFsNodeList.xhr = null;
  DashboardFsNodeList.pendingPath = null;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("navigateToFsNode()", () => {
  it("navigates to a directory and preloads its listing", async () => {
    const loadByNodeId = vi.spyOn(DashboardFsNodeList, "loadByNodeId").mockResolvedValue();
    DashboardFsNodeList.current = { id: "dir-id", name: "nested", type: "directory" };
    DashboardFsNodeList.ancestors = [{ id: "root-id", name: "root_dir" }];
    const set = vi.spyOn(m.route, "set").mockReturnValue();

    const ok = await navigateToFsNode({ id: "dir-id", type: "directory" });

    expect(ok).toBe(true);
    expect(loadByNodeId).toHaveBeenCalledWith("dir-id");
    expect(set).toHaveBeenCalledWith(FILES_DASHBOARD_URL, { path: "/root_dir/nested" });
    expect(DashboardFsNodeList.consumePendingPath("/root_dir/nested")).toBe(true);
  });

  it("opens a shared folder link like a directory", async () => {
    const loadByNodeId = vi.spyOn(DashboardFsNodeList, "loadByNodeId").mockResolvedValue();
    DashboardFsNodeList.current = { id: "alias-id", name: "S", type: "symlink" };
    const set = vi.spyOn(m.route, "set").mockReturnValue();

    const ok = await navigateToFsNode({ id: "alias-id", type: "symlink" });

    expect(ok).toBe(true);
    expect(loadByNodeId).toHaveBeenCalledWith("alias-id");
    expect(set).toHaveBeenCalledWith(FILES_DASHBOARD_URL, { path: "/S" });
  });

  it("navigates to the parent directory for a file", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({
      current: {
        id: "file-id",
        parent_id: "parent-id",
        name: "file.txt",
        type: "file",
      },
      ancestors: [
        { id: "root-id", name: "root_dir" },
        { id: "parent-id", name: "nested" },
      ],
      children: [],
    });
    const set = vi.spyOn(m.route, "set").mockReturnValue();

    const ok = await navigateToFsNode({ id: "file-id", type: "file" });

    expect(ok).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe(
      m.buildPathname(API_V1_FSNODE_BY_ID, { id: "file-id" }),
    );
    expect(set).toHaveBeenCalledWith(FILES_DASHBOARD_URL, { path: "/root_dir/nested" });
    expect(DashboardFsNodeList.pendingPath).toBeNull();
  });

  it("does not navigate when the node has no id", async () => {
    const set = vi.spyOn(m.route, "set").mockReturnValue();
    const request = vi.spyOn(m, "request").mockResolvedValue({});

    expect(await navigateToFsNode(null)).toBe(false);
    expect(await navigateToFsNode({ type: "directory" })).toBe(false);

    expect(set).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("does not navigate when the directory cannot be resolved", async () => {
    vi.spyOn(DashboardFsNodeList, "loadByNodeId").mockImplementation(() => {
      DashboardFsNodeList.error = new Error("404");
      DashboardFsNodeList.current = null;
      return Promise.resolve();
    });
    const set = vi.spyOn(m.route, "set").mockReturnValue();

    const ok = await navigateToFsNode({ id: "dir-id", type: "directory" });

    expect(ok).toBe(false);
    expect(set).not.toHaveBeenCalled();
  });

  it("does not navigate when the file cannot be resolved", async () => {
    vi.spyOn(m, "request").mockRejectedValue(new Error("404"));
    const set = vi.spyOn(m.route, "set").mockReturnValue();

    const ok = await navigateToFsNode({ id: "file-id", type: "file" });

    expect(ok).toBe(false);
    expect(set).not.toHaveBeenCalled();
  });
});
