// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { CreateDirectoryModal } from "../../modals/CreateDirectoryModal";
import { UploadMonitorModal } from "../../modals/UploadMonitor";
import { UploadManager } from "../../services/UploadManager";
import { Quota } from "../../services/Quota";
import { DashboardMobileNavBarView } from "../DashboardMobileNavBarView";

vi.mock("../../bootstrap/modal", async () => {
  const actual = await vi.importActual("../../bootstrap/modal");
  return {
    ...actual,
    showModal: vi.fn(),
  };
});

vi.mock("../../modals/Uploader", () => ({
  uploadFile: vi.fn(),
}));

import { showModal } from "../../bootstrap/modal";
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

describe("DashboardMobileNavBarView navigation", () => {
  beforeEach(setupMocks);
  afterEach(teardownMocks);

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
