import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../components/DashboardShell", () => ({
  DashboardShell: {
    view: (vnode) => vnode.children,
  },
}));
vi.mock("../../services/SharedFoldersList", () => ({
  SharedFoldersList: {
    sections: { offers: [], grants: [], outgoing: [] },
    isLoading: { offers: false, grants: false, outgoing: false },
    errors: { offers: null, grants: null, outgoing: null },
    actionError: null,
    loadAll: vi.fn(),
    loadSection: vi.fn(),
    act: vi.fn(),
    resend: vi.fn(),
    cancelOffer: vi.fn(),
  },
}));
vi.mock("@polyfile/core/ui-kit/button", () => ({
  // A function component: m() accepts it without invoking the view,
  // so the vnode keeps its attrs/children for the tests to inspect.
  default: () => ({ tag: "button" }),
}));
vi.mock("../../utils/navigateToFsNode", () => ({
  navigateToFsNode: vi.fn(() => Promise.resolve(true)),
}));

import Button from "@polyfile/core/ui-kit/button";
import { navigateToFsNode } from "../../utils/navigateToFsNode";
import { SharedFoldersList } from "../../services/SharedFoldersList";
import { SharingDashboardFoldersView } from "../SharingDashboardView";

const OFFER = {
  id: "offer-1",
  node_id: "node-1",
  node_name: "docs",
  owner: "Alice",
  role: "viewer",
  status: "pending",
  created_at: "2026-01-01T00:00:00Z",
};
const GRANT = {
  id: "grant-1",
  node_id: "node-2",
  link_node_id: "alias-2",
  node_name: "photos",
  owner: "Bob",
  role: "viewer",
  status: "accepted",
};
const OUTGOING_PENDING = {
  id: "out-1",
  node_id: "node-3",
  node_name: "mine",
  recipient_user: "Carol",
  role: "viewer",
  status: "pending",
};

/** Build a stateful vnode like Mithril would, then run oninit + view. */
const render = () => {
  const vnode = { state: {}, attrs: {} };
  SharingDashboardFoldersView.oninit(vnode);
  return { vnode, tree: SharingDashboardFoldersView.view(vnode) };
};

const treeText = (tree) => JSON.stringify(tree);

const findButtons = (tree, label = null) => {
  const found = [];
  const walk = (node) => {
    if (!node) {
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (typeof node !== "object") {
      return;
    }
    if (node.tag === Button && (label === null || node.children.includes(label))) {
      found.push(node);
    }
    walk(node.children);
  };
  walk(tree);
  return found;
};

/** Filter buttons are raw `button.btn` vnodes, exactly like the Links screen. */
const findFilterButtons = (tree, label) => {
  const found = [];
  const walk = (node) => {
    if (!node) {
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (typeof node !== "object") {
      return;
    }
    const kids = Array.isArray(node.children) ? node.children : [];
    const text = kids.map((child) => (
      typeof child === "object" && child !== null ? child.children : child
    ));
    if (node.tag === "button" && text.includes(label)) {
      found.push(node);
    }
    walk(kids);
  };
  walk(tree);
  return found;
};

beforeEach(() => {
  SharedFoldersList.sections = { offers: [OFFER], grants: [GRANT], outgoing: [OUTGOING_PENDING] };
  SharedFoldersList.isLoading = { offers: false, grants: false, outgoing: false };
  SharedFoldersList.errors = { offers: null, grants: null, outgoing: null };
  SharedFoldersList.actionError = null;
  SharedFoldersList.loadAll.mockResolvedValue([]);
  SharedFoldersList.loadSection.mockResolvedValue([]);
  SharedFoldersList.act.mockReset();
  SharedFoldersList.resend.mockReset();
  SharedFoldersList.cancelOffer.mockReset();
  navigateToFsNode.mockClear();
  navigateToFsNode.mockResolvedValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SharingDashboardFoldersView", () => {
  it("loads every section on init", () => {
    render();
    expect(SharedFoldersList.loadAll).toHaveBeenCalledTimes(1);
  });

  it("defaults to the Shared with me filter", () => {
    const { tree } = render();
    const text = treeText(tree);

    // Incoming content is visible.
    expect(text).toContain("docs");
    expect(text).toContain("photos");
    // Outgoing content is hidden.
    expect(text).not.toContain("mine");
    expect(text).not.toContain("Carol");
  });

  it("renders the filter like the Links screen", () => {
    const { tree } = render();
    const withMe = findFilterButtons(tree, "Shared with me");
    expect(withMe).toHaveLength(1);
    expect(withMe[0].attrs.className).toBe("btn btn-primary");
    const byMe = findFilterButtons(tree, "Shared by me");
    expect(byMe).toHaveLength(1);
    expect(byMe[0].attrs.className).toBe("btn btn-outline-primary");
  });

  it("shows pending offers on top, visually separated", () => {
    const { tree } = render();
    const text = treeText(tree);
    expect(text).toContain("Offer");
    expect(text).toContain("list-group-item-warning");

    const accept = findButtons(tree, "Accept");
    expect(accept).toHaveLength(1);
    accept[0].attrs.onclick();
    expect(SharedFoldersList.act).toHaveBeenCalledWith("offer-1", "accept");

    const decline = findButtons(tree, "Decline");
    expect(decline).toHaveLength(1);
    decline[0].attrs.onclick();
    expect(SharedFoldersList.act).toHaveBeenCalledWith("offer-1", "decline");
  });

  it("opens incoming folders through the recipient alias", async () => {
    findButtons(render().tree, "Open")[0].attrs.onclick();
    await vi.waitFor(() => expect(navigateToFsNode).toHaveBeenCalledWith({
      id: GRANT.link_node_id, type: "directory",
    }));
  });

  it("shows a warning and refreshes the list when the folder cannot be opened", async () => {
    navigateToFsNode.mockResolvedValue(false);
    const { vnode, tree: initialTree } = render();

    const open = findButtons(initialTree, "Open");
    open[0].attrs.onclick();
    await vi.waitFor(() => {
      expect(SharedFoldersList.actionError).toBe("This folder is no longer available.");
    });
    expect(SharedFoldersList.loadSection).toHaveBeenCalledWith("grants");

    SharedFoldersList.actionError = "This folder is no longer available.";
    const tree = SharingDashboardFoldersView.view(vnode);
    expect(treeText(tree)).toContain("This folder is no longer available.");
  });

  it("renders accepted folders with an Open button and no tombstones", () => {
    const { tree } = render();
    const text = treeText(tree);

    const open = findButtons(tree, "Open");
    expect(open).toHaveLength(1);
    // Tombstones no longer exist as a section: revoked grants disappear.
    expect(text).not.toContain("Dismiss");
    expect(text).not.toContain("Access revoked");
  });
});

describe("SharingDashboardFoldersView filters", () => {
  it("switches to Shared by me", () => {
    const { vnode, tree: initialTree } = render();
    const byMe = findFilterButtons(initialTree, "Shared by me");
    expect(byMe).toHaveLength(1);
    byMe[0].attrs.onclick();

    const tree = SharingDashboardFoldersView.view(vnode);
    const text = treeText(tree);
    expect(text).toContain("mine");
    expect(text).toContain("Carol");
    expect(text).toContain("Pending");
    expect(text).not.toContain("Offer");
  });

  it("allows cancelling outgoing pending offers", () => {
    const { vnode, tree: initialTree } = render();
    findFilterButtons(initialTree, "Shared by me")[0].attrs.onclick();

    const tree = SharingDashboardFoldersView.view(vnode);
    const cancel = findButtons(tree, "Cancel");
    expect(cancel).toHaveLength(1);
    cancel[0].attrs.onclick();
    expect(SharedFoldersList.cancelOffer).toHaveBeenCalledWith(OUTGOING_PENDING);
  });

  it("offers Re-send for folders the recipient removed", () => {
    SharedFoldersList.sections.outgoing = [{
      ...OUTGOING_PENDING,
      id: "out-2",
      status: "left",
    }];
    const { vnode, tree: initialTree } = render();
    findFilterButtons(initialTree, "Shared by me")[0].attrs.onclick();

    const tree = SharingDashboardFoldersView.view(vnode);
    const resend = findButtons(tree, "Re-send");
    expect(resend).toHaveLength(1);
    resend[0].attrs.onclick();
    expect(SharedFoldersList.resend).toHaveBeenCalledWith(
      SharedFoldersList.sections.outgoing[0],
    );
  });

  it("shows a warning for a failed action", () => {
    SharedFoldersList.actionError = "Daily limit reached";
    const { tree } = render();
    expect(treeText(tree)).toContain("Daily limit reached");
  });

  it("switches back to Shared with me", () => {
    const { vnode, tree: initialTree } = render();
    findFilterButtons(initialTree, "Shared by me")[0].attrs.onclick();
    const byMeTree = SharingDashboardFoldersView.view(vnode);

    const withMe = findFilterButtons(byMeTree, "Shared with me");
    expect(withMe).toHaveLength(1);
    withMe[0].attrs.onclick();

    const tree = SharingDashboardFoldersView.view(vnode);
    const text = treeText(tree);
    expect(text).toContain("photos");
    expect(text).not.toContain("mine");
  });

  it("shows an error notice for a failed incoming section", () => {
    SharedFoldersList.errors.grants = new Error("boom");
    const { tree } = render();
    expect(treeText(tree)).toContain("Failed to load shared folders.");
  });

  it("shows empty placeholders per filter", () => {
    SharedFoldersList.sections = {
      offers: [], grants: [], outgoing: [],
    };
    const { vnode, tree } = render();
    expect(treeText(tree)).toContain("Nothing shared with you yet.");

    findFilterButtons(tree, "Shared by me")[0].attrs.onclick();
    expect(treeText(SharingDashboardFoldersView.view(vnode)))
      .toContain("You have not shared any folders yet.");
  });
});
