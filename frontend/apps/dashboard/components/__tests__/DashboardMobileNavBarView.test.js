// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { CreateDirectoryModal } from "../../modals/CreateDirectoryModal";
import { UploadMonitorModal } from "../../modals/UploadMonitor";
import { UploadManager } from "../../services/UploadManager";
import { Quota } from "../../services/Quota";
import { DashboardFsNodeList } from "../../services/DashboardFsNodeList";
import { DashboardFsNode } from "../../models/DashboardFsNode";
import { DashboardMobileNavBarView } from "../DashboardMobileNavBarView";

vi.mock("@polyfile/core/ui-kit/modal", async () => {
  const actual = await vi.importActual("@polyfile/core/ui-kit/modal");
  return {
    ...actual,
    showModal: vi.fn(),
  };
});

vi.mock("../../modals/Uploader", () => ({
  uploadFile: vi.fn(),
}));

import { showModal } from "@polyfile/core/ui-kit/modal";
import { uploadFile } from "../../modals/Uploader";

const NAV_ITEMS = [
  { id: "files", name: "Files", url: "/files/", icon: "fa-folder" },
  { id: "shares", name: "Shares", url: "/shares", icon: "fa-share-nodes" },
];

let root = null;

const render = (component, attrs = {}) => {
  root = document.createElement("div");
  document.body.appendChild(root);
  m.render(root, m(component, attrs));
  return root;
};

const resetState = () => {
  Quota.reset();
  UploadManager.jobs = [];
};

const setupMocks = () => {
  vi.spyOn(m, "request").mockResolvedValue({ enabled: false, limits: [] });
  resetState();
  vi.clearAllMocks();
};

const teardownMocks = () => {
  vi.restoreAllMocks();
  resetState();
  root?.remove();
  root = null;
};

describe("DashboardMobileNavBarView top bar", () => {
  beforeEach(setupMocks);
  afterEach(teardownMocks);

  it("renders the action buttons", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });

    expect(element.querySelector(".btn-group")).not.toBeNull();
    expect(element.querySelector("label[aria-label='Upload files']")).not.toBeNull();
    expect(element.querySelector("button[aria-label='Upload queue']")).not.toBeNull();
    expect(element.querySelector("button[aria-label='Create folder']")).not.toBeNull();
  });

  it("renders a hidden multiple file input inside the Upload label", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });
    const input = element.querySelector("label[aria-label='Upload files'] input[type='file']");

    expect(input).not.toBeNull();
    expect(input.hasAttribute("multiple")).toBe(true);
    expect(input.className).toContain("visually-hidden");
  });

  it("hands the change event to uploadFile", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });
    const input = element.querySelector("input[type='file']");
    const event = new Event("change", { bubbles: true });

    input.dispatchEvent(event);

    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(uploadFile).toHaveBeenCalledWith(event);
  });

  it("shows the uploads badge with the active upload count", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    UploadManager.jobs = [
      { status: "uploading" },
      { status: "done" },
      { status: "queued" },
    ];
    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });
    const badge = element.querySelector("button[aria-label='Upload queue'] .badge");

    expect(badge).not.toBeNull();
    expect(badge.textContent).toBe("2");
  });

  it("leaves the action group at its default color while idle", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });

    expect(element.querySelector(".btn-group").className).not.toContain("upload-queue--");
  });

  it("marks the action group success once the queue is finished and shown", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    UploadManager.jobs = [{ status: "done" }];
    UploadManager.visible = true;
    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });

    expect(element.querySelector(".btn-group").className).toContain("upload-queue--success");
  });

  it("leaves the group at its default color after a finished queue is dismissed", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    // Dismissing the monitor hides the queue but keeps its list around.
    UploadManager.jobs = [{ status: "done" }];
    UploadManager.visible = false;
    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });

    expect(element.querySelector(".btn-group").className).not.toContain("upload-queue--success");
  });

  it("keeps the danger color on a failed queue even when dismissed", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    UploadManager.jobs = [{ status: "error", error: { code: 0 } }];
    UploadManager.visible = false;
    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });

    expect(element.querySelector(".btn-group").className).toContain("upload-queue--danger");
  });

  it("marks the action group danger and its badge red while the queue failed", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    UploadManager.jobs = [{ status: "error", error: { code: 0 } }];
    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });

    expect(element.querySelector(".btn-group").className).toContain("upload-queue--danger");
    const badge = element.querySelector("button[aria-label='Upload queue'] .badge");
    expect(badge.className).toContain("text-bg-danger");
  });

  it("opens the upload monitor modal", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });

    element.querySelector("button[aria-label='Upload queue']").click();

    expect(showModal).toHaveBeenCalledTimes(1);
    expect(showModal).toHaveBeenCalledWith(UploadMonitorModal);
  });

  it("opens the create directory modal", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });

    element.querySelector("button[aria-label='Create folder']").click();

    expect(showModal).toHaveBeenCalledTimes(1);
    expect(showModal).toHaveBeenCalledWith(CreateDirectoryModal);
  });
});

describe("DashboardMobileNavBarView read-only folder", () => {
  beforeEach(setupMocks);
  afterEach(() => {
    teardownMocks();
    DashboardFsNodeList.current = null;
  });

  it("disables Upload and Create when the current folder is read-only", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    DashboardFsNodeList.current = new DashboardFsNode({
      access: { role: "viewer", can_write: false },
    });

    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });
    const label = element.querySelector("label[aria-label='Upload files']");
    const input = element.querySelector("input[type='file']");
    const create = element.querySelector("button[aria-label='Create folder']");

    expect(label.className).toContain("disabled");
    expect(input.disabled).toBe(true);
    expect(create.disabled).toBe(true);
    expect(create.getAttribute("title")).toBe("This folder is read-only");
    expect(label.getAttribute("title")).toBe("This folder is read-only");

    // The create button must not open the modal even if it is clicked.
    create.click();
    expect(showModal).not.toHaveBeenCalled();
  });

  it("keeps Upload and Create enabled in a writable folder", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    DashboardFsNodeList.current = new DashboardFsNode({
      access: { role: "owner", can_write: true },
    });

    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });
    const label = element.querySelector("label[aria-label='Upload files']");
    const input = element.querySelector("input[type='file']");
    const create = element.querySelector("button[aria-label='Create folder']");

    expect(label.className).not.toContain("disabled");
    expect(input.disabled).toBe(false);
    expect(create.disabled).toBe(false);
    expect(create.getAttribute("title")).toBeNull();

    create.click();
    expect(showModal).toHaveBeenCalledWith(CreateDirectoryModal);
  });
});

describe("DashboardMobileNavBarView navigation", () => {
  beforeEach(setupMocks);
  afterEach(teardownMocks);

  it("links the Polyfile brand to the home page", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });
    const brand = element.querySelector(".navbar-brand");

    expect(brand.textContent).toBe("Polyfile");
    expect(brand.getAttribute("href")).toContain("/files");
  });

  it("contains navigation links with icons", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });
    const collapse = element.querySelector(".navbar-collapse");
    const links = collapse.querySelectorAll(".nav-link");

    expect(links.length).toBe(2);
    expect(links[0].textContent).toContain("Files");
    expect(links[0].querySelector(".fa-folder")).not.toBeNull();
    expect(links[1].textContent).toContain("Shares");
    expect(links[1].querySelector(".fa-share-nodes")).not.toBeNull();
  });

  it("no longer contains Upload or Create controls", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    const element = render(DashboardMobileNavBarView, { items: NAV_ITEMS });
    const collapse = element.querySelector(".navbar-collapse");

    expect(collapse.querySelector("input[type='file']")).toBeNull();
    expect(collapse.querySelector("button[aria-label='Create folder']")).toBeNull();
    expect(collapse.querySelector("button[aria-label='Upload queue']")).toBeNull();
  });

  it("marks the active navigation link", () => {
    Quota.data = { enabled: false, source: null, limits: [] };
    const element = render(DashboardMobileNavBarView, {
      items: NAV_ITEMS,
      activeId: "shares",
    });
    const links = element.querySelectorAll(".navbar-nav .nav-link");

    expect(links[0].className).not.toContain("active");
    expect(links[1].className).toContain("active");
  });
});
