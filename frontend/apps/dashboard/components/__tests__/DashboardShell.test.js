// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { DockedMonitors } from "../DashboardShell";
import { UploadManager } from "../../services/UploadManager";
import { CopyManager } from "../../services/CopyManager";

/**
 * Tests for the bottom-right monitor stack. Uploads and copies are two
 * separate queues with the same contract, so the shell can render one or
 * both panels at the same time.
 */

const mount = (component) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  m.mount(root, component);
  m.redraw.sync();
  return root;
};

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  UploadManager.reset();
  CopyManager.reset();
});

afterEach(() => {
  m.mount(document.body, null);
  document.body.innerHTML = "";
  UploadManager.reset();
  CopyManager.reset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DockedMonitors", () => {
  it("is empty when both queues are hidden", () => {
    const element = mount(DockedMonitors);
    expect(element.querySelector(".upload-monitor-stack")).toBeNull();
  });

  it("shows the upload panel", () => {
    UploadManager.visible = true;
    const element = mount(DockedMonitors);
    expect(element.querySelectorAll(".upload-monitor")).toHaveLength(1);
    expect(element.querySelector(".upload-monitor__header").textContent)
      .toContain("No uploads");
  });

  it("shows the copy panel", () => {
    CopyManager.visible = true;
    const element = mount(DockedMonitors);
    expect(element.querySelectorAll(".upload-monitor")).toHaveLength(1);
    expect(element.querySelector(".upload-monitor__header").textContent)
      .toContain("No copies");
  });

  it("stacks both queues when both are active", () => {
    UploadManager.visible = true;
    CopyManager.visible = true;
    const element = mount(DockedMonitors);
    expect(element.querySelectorAll(".upload-monitor")).toHaveLength(2);
  });
});
