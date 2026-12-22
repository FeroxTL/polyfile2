import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../components/DashboardShell", () => ({
  DashboardShell: { view: (vnode) => vnode.children },
}));
vi.mock("../../modals/PermanentDeleteShareModal", () => ({
  showPermanentDeleteShareModal: vi.fn(),
}));
vi.mock("@polyfile/core/ui-kit/modal", () => ({
  showModal: vi.fn(),
  closeModal: vi.fn(),
}));
vi.mock("../../utils/navigateToFsNode", () => ({
  navigateToFsNode: vi.fn(),
}));

import { showPermanentDeleteShareModal } from "../../modals/PermanentDeleteShareModal";
import { showModal } from "@polyfile/core/ui-kit/modal";
import { ShareList } from "../../services/ShareList";
import { navigateToFsNode } from "../../utils/navigateToFsNode";
import { ShareDirectoryModal } from "../../modals/ShareDirectoryModal";
import { SharesDashboardView } from "../SharesDashboardView";

const createService = () => ({
  items: [],
  status: "active",
  page: 2,
  pageSize: 25,
  isLoading: false,
  error: null,
  actionError: null,
  load: vi.fn().mockResolvedValue({}),
  revoke: vi.fn().mockResolvedValue(),
  deletePermanent: vi.fn().mockResolvedValue(),
});

const createVnode = (service = createService()) => ({
  state: { service },
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(showPermanentDeleteShareModal).mockClear();
  vi.mocked(showModal).mockClear();
  vi.mocked(navigateToFsNode).mockClear();
});

describe("SharesDashboardView filters", () => {
  it("loads the default filter on init", () => {
    const load = vi.spyOn(ShareList, "load").mockResolvedValue({});
    const vnode = { state: {} };

    SharesDashboardView.oninit(vnode);

    expect(vnode.state.service).toBe(ShareList);
    expect(load).toHaveBeenCalledWith({ status: "all", page: 1, pageSize: 25 });
  });

  it("reloads the first page when the status filter changes", () => {
    const service = createService();
    const vnode = createVnode(service);

    SharesDashboardView.setStatus(vnode, "revoked");

    expect(service.load).toHaveBeenCalledWith({
      status: "revoked",
      page: 1,
      pageSize: 25,
    });
  });
});

describe("SharesDashboardView actions", () => {
  it("revokes a share and reloads the current filtered page", async () => {
    const service = createService();
    const vnode = createVnode(service);
    const share = { id: "token" };

    SharesDashboardView.revokeShare(vnode, share);

    await vi.waitFor(() => {
      expect(service.load).toHaveBeenCalledWith({
        status: "active",
        page: 2,
        pageSize: 25,
      });
    });
    expect(service.revoke).toHaveBeenCalledWith(share);
  });

  it("navigates to a shared node through the shared helper", async () => {
    vi.mocked(navigateToFsNode).mockResolvedValue(true);
    const share = {
      id: "token",
      status: "active",
      root_fs_node: { id: "33333333-3333-3333-3333-333333333333", type: "directory" },
    };

    await SharesDashboardView.navigateToNode(createVnode(), share);

    expect(navigateToFsNode).toHaveBeenCalledWith(share.root_fs_node);
  });

  it("does not navigate when the share has no node id", async () => {
    vi.mocked(navigateToFsNode).mockResolvedValue(false);

    await SharesDashboardView.navigateToNode(
      createVnode(),
      { id: "token", root_fs_node: {} },
    );

    expect(navigateToFsNode).toHaveBeenCalledWith(null);
  });

  it("shows a warning and reloads when the link target is gone", async () => {
    vi.mocked(navigateToFsNode).mockResolvedValue(false);
    const service = createService();
    service.load.mockResolvedValue({});
    const vnode = createVnode(service);
    const share = {
      id: "token",
      root_fs_node: { id: "33333333-3333-3333-3333-333333333333", type: "directory" },
    };

    await SharesDashboardView.navigateToNode(vnode, share);

    expect(service.load).toHaveBeenCalledWith({
      status: "active",
      page: 2,
      pageSize: 25,
    });
    expect(service.actionError).toBe("This folder is no longer available.");
    expect(
      JSON.stringify(SharesDashboardView.view(vnode)),
    ).toContain("This folder is no longer available.");
  });

  it("opens the share modal with share data and callbacks", () => {
    const share = {
      id: "token",
      status: "active",
      url: "https://example.com/s/token/",
      root_fs_node: {
        id: "11111111-1111-1111-1111-111111111111",
        name: "file.txt",
        type: "file",
      },
    };

    SharesDashboardView.openShareModal(createVnode(), share);

    expect(showModal).toHaveBeenCalledTimes(1);
    const [[ModalComponent, attrs]] = showModal.mock.calls;
    expect(ModalComponent).toBe(ShareDirectoryModal);
    expect(attrs.share).toBe(share);
    expect(attrs.nodeId).toBe("11111111-1111-1111-1111-111111111111");
    expect(attrs.type).toBe("file");
    expect(typeof attrs.onUpdate).toBe("function");
  });

  it("keeps the share row in sync after the modal updates it", () => {
    const share = {
      id: "old-token",
      status: "expired",
      url: null,
      expires_at: "2020-01-01T00:00:00.000Z",
      revoked_at: null,
      root_fs_node: {
        id: "11111111-1111-1111-1111-111111111111",
        name: "file.txt",
        type: "file",
      },
    };

    SharesDashboardView.openShareModal(createVnode(), share);

    const [[, attrs]] = showModal.mock.calls;

    attrs.onUpdate({
      id: "new-token",
      url: "https://example.com/s/new-token/",
      status: "active",
      expires_at: "2030-01-01T00:00:00.000Z",
      revoked_at: null,
    });

    expect(share).toMatchObject({
      id: "new-token",
      status: "active",
      url: "https://example.com/s/new-token/",
      expires_at: "2030-01-01T00:00:00.000Z",
      revoked_at: null,
    });

    attrs.onUpdate(null);

    expect(share.status).toBe("revoked");
    expect(share.url).toBeNull();
  });

  it("renders share actions for shares", () => {
    const share = {
      id: "token",
      status: "active",
      url: "https://example.com/s/token/",
      root_fs_node: { name: "file.txt", type: "file" },
    };

    const item = SharesDashboardView.renderItem(createVnode(), share);
    const buttons = JSON.stringify(item);

    expect(buttons).toContain("fa-trash");
  });

  it("asks for confirmation before deleting a share permanently", async () => {
    const service = createService();
    const vnode = createVnode(service);
    const share = { id: "token" };

    SharesDashboardView.deleteShare(vnode, share);

    expect(showPermanentDeleteShareModal).toHaveBeenCalledTimes(1);
    const [[attrs]] = showPermanentDeleteShareModal.mock.calls;

    await attrs.onConfirm();

    expect(service.deletePermanent).toHaveBeenCalledWith(share);
    expect(service.load).toHaveBeenCalledWith({
      status: "active",
      page: 2,
      pageSize: 25,
    });
  });
});
