import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@polyfile/core/ui-kit/modal", () => ({
  Modal: {},
  closeModal: vi.fn(),
  showModal: vi.fn(),
}));

import { closeModal } from "@polyfile/core/ui-kit/modal";
import { Spinner } from "@polyfile/core/ui-kit/spinner";
import { NodeAccessService } from "../../services/NodeAccessService";
import {
  PRESET_CUSTOM,
  PRESET_NEVER,
  toDateTimeLocalValue,
} from "../ShareExpiration";
import {
  ShareDirectoryModal,
  renderTabs as renderShareTabs,
  isShareActive,
  resolveShareStatus,
} from "../ShareDirectoryModal";

// Mock ShareService
const { mockCreate, mockRevoke } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockRevoke: vi.fn(),
}));

vi.mock("../../services/ShareService", () => ({
  ShareService: {
    create: mockCreate,
    revoke: mockRevoke,
  },
}));

vi.mock("../../services/NodeAccessService", () => ({
  NodeAccessService: {
    load: vi.fn(() => Promise.resolve([])),
    create: vi.fn(),
    updateRole: vi.fn(),
    remove: vi.fn(),
    revokeAll: vi.fn(),
  },
}));

const activeShare = {
  id: "4c5e1f46-8e9a-4b7a-9e64-6d3f1c2a7b10",
  url: "https://example.com/s/4c5e1f46-8e9a-4b7a-9e64-6d3f1c2a7b10/",
  status: "active",
  expires_at: "2030-01-01T00:00:00.000Z",
  revoked_at: null,
};

const savedShare = {
  ...activeShare,
  expires_at: "2030-01-08T00:00:00.000Z",
};

const AUTO_SAVE_DEBOUNCE_MS = 500;

const createVnode = (attrs = {}) => {
  const shareData = attrs.share === null ? null : (attrs.share || activeShare);
  const vnode = {
    attrs: {
      share: shareData,
      nodeId: attrs.nodeId || "11111111-1111-1111-1111-111111111111",
      type: attrs.type || "file",
      onUpdate: attrs.onUpdate || vi.fn(),
      modalId: ["modal"],
    },
    state: {},
  };

  ShareDirectoryModal.oninit(vnode);

  if (typeof attrs.formExpiresAt === "string") {
    vnode.state.formExpiresAt = attrs.formExpiresAt;
  }

  return vnode;
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.mocked(closeModal).mockClear();
  mockCreate.mockClear();
  mockRevoke.mockClear();
});

describe("ShareDirectoryModal.submit()", () => {
  it("creates a share with the selected expiration", async () => {
    const mockData = {
      id: "token",
      url: "https://example.com/s/token/",
      status: "active",
      expires_at: "2030-01-02T03:04:00.000Z",
      revoked_at: null,
    };
    mockCreate.mockResolvedValue(mockData);

    const onUpdate = vi.fn();
    const vnode = createVnode({ share: null, onUpdate });
    vnode.state.preset = PRESET_CUSTOM;
    vnode.state.formExpiresAt = "2030-01-02T03:04";
    const expiresAt = new Date(vnode.state.formExpiresAt).toISOString();

    ShareDirectoryModal.submit(vnode);

    await vi.waitFor(() => {
      expect(vnode.state.loading).toBe(false);
    });
    expect(mockCreate).toHaveBeenCalledWith(vnode.attrs.nodeId, expiresAt);
    expect(onUpdate).toHaveBeenCalledWith(mockData);
    expect(vnode.state.shareLink).toBe(mockData.url);
    expect(vnode.state.error).toBeNull();
  });

  it("rejects a custom expiration in the past", () => {
    const vnode = createVnode({ share: null });
    vnode.state.preset = PRESET_CUSTOM;
    vnode.state.formExpiresAt = "2020-01-02T03:04";

    ShareDirectoryModal.submit(vnode);

    expect(mockCreate).not.toHaveBeenCalled();
    expect(vnode.state.expirationError).toBe("Expiration must be in the future.");
  });

  it("sends null when the expiration is set to never", async () => {
    const mockData = {
      id: activeShare.id,
      url: activeShare.url,
      status: "active",
      expires_at: null,
      revoked_at: null,
    };
    mockCreate.mockResolvedValue(mockData);

    const vnode = createVnode({ share: null });
    vnode.state.preset = PRESET_NEVER;
    vnode.state.formExpiresAt = "";

    ShareDirectoryModal.submit(vnode);

    await vi.waitFor(() => {
      expect(vnode.state.loading).toBe(false);
    });
    expect(mockCreate).toHaveBeenCalledWith(vnode.attrs.nodeId, null);
  });
});

describe("ShareDirectoryModal expiration presets", () => {
  it("saves a selected preset immediately", async () => {
    mockCreate.mockResolvedValue(savedShare);

    const onUpdate = vi.fn();
    const vnode = createVnode({ onUpdate });
    const originalForm = vnode.state.formExpiresAt;

    ShareDirectoryModal.setPreset(vnode, "7d");

    await vi.waitFor(() => {
      expect(vnode.state.saveStatus).toBe("saved");
    });
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCreate).toHaveBeenCalledWith(vnode.attrs.nodeId, expect.any(String));
    expect(vnode.state.formExpiresAt).not.toBe(originalForm);
    expect(vnode.state.savedFormExpiresAt).toBe(vnode.state.formExpiresAt);
    expect(onUpdate).toHaveBeenCalledWith(savedShare);
  });

  it("saves 'never expires' as null", async () => {
    mockCreate.mockResolvedValue({ ...activeShare, expires_at: null });

    const vnode = createVnode();

    ShareDirectoryModal.setPreset(vnode, PRESET_NEVER);

    await vi.waitFor(() => {
      expect(vnode.state.saveStatus).toBe("saved");
    });
    expect(mockCreate).toHaveBeenCalledWith(vnode.attrs.nodeId, null);
    expect(vnode.state.formExpiresAt).toBe("");
  });

  it("does not save when the value did not change", () => {
    const vnode = createVnode();

    ShareDirectoryModal.setPreset(vnode, PRESET_CUSTOM);

    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("debounces custom expiration saves", async () => {
    vi.useFakeTimers();
    mockCreate.mockResolvedValue(savedShare);

    const vnode = createVnode();
    ShareDirectoryModal.setPreset(vnode, PRESET_CUSTOM);
    ShareDirectoryModal.setCustomExpiration(vnode, "2030-02-03T04:05");
    ShareDirectoryModal.setCustomExpiration(vnode, "2030-02-03T04:06");

    expect(mockCreate).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS);

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCreate.mock.calls[0][1]).toBe(new Date("2030-02-03T04:06").toISOString());
  });

  it("rejects a custom date in the past without saving", async () => {
    vi.useFakeTimers();

    const vnode = createVnode();
    ShareDirectoryModal.setPreset(vnode, PRESET_CUSTOM);
    ShareDirectoryModal.setCustomExpiration(vnode, "2020-01-01T00:00");

    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS);

    expect(mockCreate).not.toHaveBeenCalled();
    expect(vnode.state.expirationError).toBe("Expiration must be in the future.");
  });

  it("reactivates a revoked share that had no expiration when 'never' is chosen", async () => {
    const revokedShare = {
      id: "token",
      url: null,
      status: "revoked",
      expires_at: null,
      revoked_at: "2021-01-01T00:00:00.000Z",
    };
    mockCreate.mockResolvedValue({ ...activeShare, expires_at: null });

    const vnode = createVnode({ share: revokedShare });
    expect(vnode.state.preset).toBe("");

    const body = JSON.stringify(ShareDirectoryModal.renderBody(vnode));
    expect(body).toContain("Choose expiration…");

    ShareDirectoryModal.setPreset(vnode, PRESET_NEVER);

    await vi.waitFor(() => {
      expect(vnode.state.saveStatus).toBe("saved");
    });
    expect(mockCreate).toHaveBeenCalledWith(vnode.attrs.nodeId, null);
  });

  it("flushes a pending custom edit when the modal is removed", () => {
    vi.useFakeTimers();
    mockCreate.mockResolvedValue(savedShare);

    const vnode = createVnode();
    ShareDirectoryModal.setPreset(vnode, PRESET_CUSTOM);
    ShareDirectoryModal.setCustomExpiration(vnode, "2030-02-03T04:06");

    ShareDirectoryModal.onremove(vnode);

    expect(mockCreate).toHaveBeenCalledWith(
      vnode.attrs.nodeId,
      new Date("2030-02-03T04:06").toISOString()
    );
  });

  it("rolls back to the saved value when auto-save fails", async () => {
    mockCreate.mockRejectedValue({ response: { detail: "Share is locked." } });

    const vnode = createVnode();
    const originalForm = vnode.state.formExpiresAt;

    ShareDirectoryModal.setPreset(vnode, "7d");

    await vi.waitFor(() => {
      expect(vnode.state.error).toBe("Share is locked.");
    });
    expect(vnode.state.preset).toBe(PRESET_CUSTOM);
    expect(vnode.state.formExpiresAt).toBe(originalForm);
    expect(vnode.state.saveStatus).toBeNull();
  });

  it("renders presets, the saved date and the save indicator", () => {
    const vnode = createVnode();
    vnode.state.saveStatus = "saving";

    const body = JSON.stringify(ShareDirectoryModal.renderBody(vnode));

    expect(body).toContain("Never expires");
    expect(body).toContain("7 days");
    expect(body).toContain("Custom…");
    expect(body).toContain("Expires on");
    expect(body).toContain("Saving…");
  });
});

describe("ShareDirectoryModal status", () => {
  const expiredShare = {
    id: "token",
    url: null,
    status: "expired",
    expires_at: "2020-01-01T00:00:00.000Z",
    revoked_at: null,
  };

  it("shows an expired notice and badge for an expired share", () => {
    const vnode = createVnode({ share: expiredShare });

    const body = JSON.stringify(ShareDirectoryModal.renderBody(vnode));

    expect(body).toContain("has expired");
    expect(body).toContain("Expired");
    expect(body).toContain("Expired on");
  });

  it("derives the expired status from expires_at when the API omits status", () => {
    const share = {
      id: "token",
      url: "https://example.com/s/token/",
      expires_at: "2020-01-01T00:00:00.000Z",
    };

    expect(resolveShareStatus(share)).toBe("expired");
    expect(isShareActive(share)).toBe(false);

    const vnode = createVnode({ share });
    const body = JSON.stringify(ShareDirectoryModal.renderBody(vnode));

    expect(body).toContain("has expired");
    expect(body).toContain("\"disabled\":true");
  });

  it("prioritizes revocation over expiration", () => {
    const share = {
      id: "token",
      url: null,
      status: "revoked",
      expires_at: "2020-01-01T00:00:00.000Z",
      revoked_at: "2021-01-01T00:00:00.000Z",
    };

    expect(resolveShareStatus(share)).toBe("revoked");

    const body = JSON.stringify(ShareDirectoryModal.renderBody(createVnode({ share })));

    expect(body).toContain("has been revoked");
  });

  it("does not show a lifecycle notice for an active share", () => {
    const body = JSON.stringify(ShareDirectoryModal.renderBody(createVnode()));

    expect(body).toContain("Active");
    expect(body).not.toContain("has expired");
    expect(body).not.toContain("has been revoked");
  });
});

describe("ShareDirectoryModal.revoke()", () => {
  it("revokes the share, clears the link and shows the revoked state", async () => {
    mockRevoke.mockResolvedValue();

    const onUpdate = vi.fn();
    const vnode = createVnode({ onUpdate });

    ShareDirectoryModal.revoke(vnode);

    await vi.waitFor(() => {
      expect(vnode.state.revoked).toBe(true);
    });
    expect(onUpdate).toHaveBeenCalledWith(null);
    expect(vnode.state.shareLink).toBe("");
    expect(vnode.state.formExpiresAt).toBe("");
    expect(vnode.state.preset).toBe(PRESET_NEVER);
    expect(vnode.state.loading).toBe(false);
    expect(vnode.state.error).toBeNull();
    expect(closeModal).not.toHaveBeenCalled();
  });

  it("shows an error and keeps the modal open when revocation fails", async () => {
    mockRevoke.mockRejectedValue({
      response: { detail: "Share does not exist." },
    });

    const onUpdate = vi.fn();
    const vnode = createVnode({ onUpdate });

    ShareDirectoryModal.revoke(vnode);

    await vi.waitFor(() => {
      expect(vnode.state.error).toBe("Share does not exist.");
    });
    expect(closeModal).not.toHaveBeenCalled();
    expect(vnode.state.shareLink).toBe(activeShare.url);
    expect(vnode.state.loading).toBe(false);
    expect(vnode.state.revoked).toBe(false);
  });

  it("ignores clicks while another share request is running", () => {
    const onUpdate = vi.fn();
    const vnode = createVnode({ onUpdate });
    vnode.state.loading = true;

    ShareDirectoryModal.revoke(vnode);

    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("ignores clicks while an expiration is being saved", () => {
    const onUpdate = vi.fn();
    const vnode = createVnode({ onUpdate });
    vnode.state.saving = true;

    ShareDirectoryModal.revoke(vnode);

    expect(onUpdate).not.toHaveBeenCalled();
  });
});

describe("share expiration helpers", () => {
  it("round-trips a local datetime value through the ISO conversion", () => {
    const value = "2030-01-02T03:04";

    expect(toDateTimeLocalValue(new Date(value).toISOString())).toBe(value);
  });
});

const ACCEPTED_GRANT = {
  id: "g-accepted",
  recipient_user: "Bob",
  user_id: 7,
  role: "viewer",
  state: "accepted",
};
const EDITOR_GRANT = {
  id: "g-editor",
  recipient_user: "Carol",
  role: "editor",
  state: "accepted",
};
const PENDING_GRANT = {
  id: "g-pending",
  recipient_user: "Dave",
  role: "viewer",
  state: "pending",
};

describe("ShareDirectoryModal users tab", () => {
  const usersVnode = (grants) => {
    const vnode = createVnode();
    vnode.state.activeTab = "users";
    vnode.state.grants = grants;
    return vnode;
  };

  afterEach(() => {
    vi.mocked(NodeAccessService.load).mockClear();
    vi.mocked(NodeAccessService.create).mockClear();
    vi.mocked(NodeAccessService.updateRole).mockClear();
    vi.mocked(NodeAccessService.remove).mockClear();
    vi.mocked(NodeAccessService.revokeAll).mockClear();
  });

  it("renders recipients with role selects and per-user actions", () => {
    const body = JSON.stringify(
      ShareDirectoryModal.renderBody(usersVnode([ACCEPTED_GRANT, PENDING_GRANT])),
    );

    expect(body).toContain("Bob");
    expect(body).toContain("Dave");
    expect(body).toContain("Pending");
    expect(body).toContain("Revoke");
    expect(body).toContain("Cancel");
  });

  it("replaces the row instead of duplicating it when a user is shared again", async () => {
    const updated = { ...ACCEPTED_GRANT, role: "editor" };
    vi.mocked(NodeAccessService.create).mockResolvedValue(updated);
    // Keep the oninit load in sync so its late callback cannot clobber the list.
    NodeAccessService.load.mockResolvedValue([ACCEPTED_GRANT, EDITOR_GRANT]);
    const vnode = usersVnode([ACCEPTED_GRANT, EDITOR_GRANT]);
    vnode.state.userId = "Bob";

    ShareDirectoryModal.submitUser(vnode);
    await vi.waitFor(() => {
      expect(vnode.state.grants).toEqual([EDITOR_GRANT, updated]);
    });
  });

  it("does not resurrect grants replaced by a reload while the create is in flight", async () => {
    let resolveCreate = null;
    vi.mocked(NodeAccessService.create).mockReturnValue(
      new Promise((resolve) => { resolveCreate = resolve; }),
    );
    // Keep the oninit load in sync so its late callback cannot clobber the list.
    NodeAccessService.load.mockResolvedValue([ACCEPTED_GRANT]);
    const vnode = usersVnode([ACCEPTED_GRANT]);
    vnode.state.userId = "Bob";

    ShareDirectoryModal.submitUser(vnode);

    // A revoke elsewhere replaced the list while the POST was in flight.
    NodeAccessService.load.mockResolvedValue([EDITOR_GRANT]);
    await ShareDirectoryModal.reloadGrants(vnode);

    const newGrant = { id: "g-carol", recipient_user: "Eve", role: "viewer", state: "accepted" };
    resolveCreate(newGrant);

    await vi.waitFor(() => {
      expect(vnode.state.grants).toEqual([EDITOR_GRANT, newGrant]);
    });
  });

  it("enables the role select for pending offers and read-only records are locked", () => {
    const pendingBody = JSON.stringify(
      ShareDirectoryModal.renderBody(usersVnode([PENDING_GRANT])),
    );
    expect(pendingBody).not.toContain("\"disabled\":true");

    const declinedBody = JSON.stringify(
      ShareDirectoryModal.renderBody(usersVnode([
        { ...ACCEPTED_GRANT, state: "declined" },
      ])),
    );
    expect(declinedBody).toContain("\"disabled\":true");
  });

  it("shows a saving spinner and flashes the row after a role change", async () => {
    vi.useFakeTimers();
    const grant = { ...ACCEPTED_GRANT };
    // The oninit load re-populates the list asynchronously; keep it in sync.
    NodeAccessService.load.mockResolvedValue([grant]);
    NodeAccessService.updateRole.mockResolvedValue({ role: "editor" });

    const vnode = usersVnode([grant]);

    ShareDirectoryModal.changeGrantRole(vnode, grant, "editor");

    expect(vnode.state.savingGrantId).toBe("g-accepted");
    let body = JSON.stringify(ShareDirectoryModal.renderBody(vnode));
    expect(body).toContain("grant-row-saving");

    // Microtasks flush first: the row flashes "saved", the select is enabled.
    await vi.advanceTimersByTimeAsync(0);
    expect(vnode.state.savingGrantId).toBeNull();
    expect(vnode.state.savedGrantId).toBe("g-accepted");
    body = JSON.stringify(ShareDirectoryModal.renderBody(vnode));
    expect(body).toContain("grant-row-saved");

    // The flash fades out after the feedback window.
    await vi.advanceTimersByTimeAsync(1600);
    expect(vnode.state.savedGrantId).toBeNull();
  });

  it("does not flash the row when the role change fails", async () => {
    const grant = { ...ACCEPTED_GRANT };
    NodeAccessService.updateRole.mockRejectedValue({ response: { detail: "Denied" } });

    const vnode = usersVnode([grant]);
    ShareDirectoryModal.changeGrantRole(vnode, grant, "editor");

    await vi.waitFor(() => {
      expect(vnode.state.grantActionError).toBe("Denied");
    });
    expect(vnode.state.savingGrantId).toBeNull();
    expect(vnode.state.savedGrantId).toBeNull();
  });

  it("changes a role optimistically and rolls back on failure", async () => {
    const grant = { ...ACCEPTED_GRANT };
    NodeAccessService.updateRole.mockRejectedValue({ response: { detail: "Denied" } });

    const vnode = usersVnode([grant]);
    ShareDirectoryModal.changeGrantRole(vnode, grant, "editor");

    expect(grant.role).toBe("editor");

    await vi.waitFor(() => {
      expect(grant.role).toBe("viewer");
      expect(vnode.state.grantActionError).toBe("Denied");
    });
    expect(NodeAccessService.updateRole).toHaveBeenCalledWith(
      vnode.attrs.nodeId, "g-accepted", "editor",
    );
  });

  it("removes one recipient and reloads the list", async () => {
    NodeAccessService.remove.mockResolvedValue({});
    NodeAccessService.load.mockResolvedValue([EDITOR_GRANT]);

    const vnode = usersVnode([ACCEPTED_GRANT, EDITOR_GRANT]);
    ShareDirectoryModal.removeGrant(vnode, ACCEPTED_GRANT);

    await vi.waitFor(() => {
      expect(vnode.state.grants).toEqual([EDITOR_GRANT]);
    });
    expect(NodeAccessService.remove).toHaveBeenCalledWith(vnode.attrs.nodeId, "g-accepted");
  });

  it("revokes everyone and reloads the list", async () => {
    NodeAccessService.revokeAll.mockResolvedValue({ removed: 2 });
    NodeAccessService.load.mockResolvedValue([]);

    const vnode = usersVnode([ACCEPTED_GRANT, EDITOR_GRANT]);
    ShareDirectoryModal.revokeAllGrants(vnode);

    await vi.waitFor(() => {
      expect(vnode.state.grants).toEqual([]);
      expect(vnode.state.revokingAll).toBe(false);
    });
    expect(NodeAccessService.revokeAll).toHaveBeenCalledWith(vnode.attrs.nodeId);
  });

  it("shows the recipients count badge on the Users tab", () => {
    const vnode = usersVnode([ACCEPTED_GRANT, PENDING_GRANT]);
    const activeTabs = JSON.stringify(renderShareTabs(vnode, "users"));
    const inactiveTabs = JSON.stringify(renderShareTabs(vnode, "public-link"));

    // The badge variant follows the tab state: light on the blue active
    // button, primary-colored on the white inactive one.
    expect(activeTabs).toContain("text-bg-light");
    expect(inactiveTabs).toContain("text-bg-secondary");
    expect(activeTabs).toContain('"children":"2"');
  });

  it("hides the Users tab badge when the list is empty", () => {
    const vnode = usersVnode([]);
    const tabs = JSON.stringify(renderShareTabs(vnode, "users"));

    expect(tabs).not.toContain("badge");
    // The toggle spans half of the modal width (Bootstrap-style utility).
    expect(tabs).toContain("min-v-50");
  });

  it("shows 'Revoke from everyone' in the users-tab footer and plain Revoke on the link tab", () => {
    const usersFooter = JSON.stringify(
      ShareDirectoryModal.renderFooter(usersVnode([ACCEPTED_GRANT])),
    );
    expect(usersFooter).toContain("Revoke from everyone");
    expect(usersFooter).not.toContain("Create link");

    const emptyFooter = JSON.stringify(
      ShareDirectoryModal.renderFooter(usersVnode([])),
    );
    expect(emptyFooter).toContain("\"disabled\":true");

    const linkFooter = JSON.stringify(
      ShareDirectoryModal.renderFooter(createVnode()),
    );
    expect(linkFooter).toContain("Revoke");
    expect(linkFooter).not.toContain("Revoke from everyone");
  });
});

describe("ShareDirectoryModal loading feedback", () => {
  const collectButtons = (tree) => {
    const found = [];
    const walk = (node) => {
      if (!node || typeof node !== "object") {
        return;
      }
      if (Array.isArray(node.children)) {
        node.children.forEach(walk);
      } else if (node.children && typeof node.children === "object" && !Array.isArray(node.children)) {
        walk(node.children);
      }
      if (typeof node.attrs?.type === "string") {
        found.push(node);
      }
    };
    walk(tree);
    return found;
  };

  const findButton = (buttons, label) => buttons.find(
    (button) => Array.isArray(button.children) && button.children.includes(label),
  );

  it("shows a spinner inside the Create link button while loading", () => {
    const vnode = createVnode({ share: null });
    vnode.state.loading = true;

    const createButton = findButton(collectButtons(ShareDirectoryModal.renderFooter(vnode)), "Create link");

    expect(createButton).toBeDefined();
    expect(createButton.attrs.disabled).toBe(true);
    expect(createButton.children[0].tag).toBe(Spinner);
  });

  it("shows a spinner inside the Revoke button while loading", () => {
    const vnode = createVnode();
    vnode.state.loading = true;

    const revokeButton = findButton(collectButtons(ShareDirectoryModal.renderFooter(vnode)), "Revoke");

    expect(revokeButton).toBeDefined();
    expect(revokeButton.attrs.disabled).toBe(true);
    expect(revokeButton.children[0].tag).toBe(Spinner);
  });

  it("shows a spinner inside the Share button instead of swapping its label", () => {
    const vnode = createVnode();
    vnode.state.activeTab = "users";
    vnode.state.sharingUser = true;

    const shareButton = findButton(collectButtons(ShareDirectoryModal.renderUsersSection(vnode)), "Share");

    expect(shareButton).toBeDefined();
    expect(shareButton.attrs.disabled).toBe(true);
    expect(shareButton.children[0].tag).toBe(Spinner);
    expect(shareButton.children).not.toContain("Sharing…");
  });

  it("shows a spinner inside Revoke from everyone instead of swapping its label", () => {
    const vnode = createVnode();
    vnode.state.activeTab = "users";
    vnode.state.grants = [ACCEPTED_GRANT];
    vnode.state.revokingAll = true;

    const revokeAllButton = findButton(
      collectButtons(ShareDirectoryModal.renderFooter(vnode)),
      "Revoke from everyone",
    );

    expect(revokeAllButton).toBeDefined();
    expect(revokeAllButton.attrs.disabled).toBe(true);
    expect(revokeAllButton.children[0].tag).toBe(Spinner);
    expect(revokeAllButton.children).not.toContain("Revoking…");
  });

  it("keeps the buttons enabled and without a spinner when nothing is loading", () => {
    const vnode = createVnode();

    const revokeButton = findButton(collectButtons(ShareDirectoryModal.renderFooter(vnode)), "Revoke");

    expect(revokeButton).toBeDefined();
    expect(revokeButton.attrs.disabled).toBe(false);
    expect(revokeButton.children.some((child) => child?.tag === Spinner)).toBe(false);
  });

  it("does not render a body-level spinner while loading", () => {
    const vnode = createVnode({ share: null });
    vnode.state.loading = true;

    const body = JSON.stringify(ShareDirectoryModal.renderBody(vnode));

    expect(body).not.toContain("spinner-border text-primary");
  });
});
