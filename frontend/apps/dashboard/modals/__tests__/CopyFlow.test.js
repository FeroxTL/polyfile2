// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { FsNodeList } from "@polyfile/core/services/FsNodeList";
import {
  ModalsAndBackdrop,
  closeTopModal,
  isModalOpen,
  showModal,
} from "@polyfile/core/ui-kit/modal";
import { CopyFsNodeModal } from "../CopyFsNodeModal";
import { UploadMonitorDocked } from "../UploadMonitor";
import { CopyManager } from "../../services/CopyManager";
import { DashboardFsNodeList } from "../../services/DashboardFsNodeList";

/**
 * End-to-end check of the "Copy to" flow on real components: the picker hands
 * the selection to the queue, the shared monitor takes over, and closing it
 * leaves no dialog or backdrop behind.
 */

const NODE = {
  id: "11111111-1111-1111-1111-111111111111",
  name: "report.txt",
  type: "file",
};

const Shell = {
  view: () => [m(UploadMonitorDocked), m(ModalsAndBackdrop)],
};

let root = null;

const flush = (ms = 0) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Number of dialogs and backdrops currently in the document. */
const count = (selector) => document.querySelectorAll(selector).length;

beforeEach(() => {
  // Narrow viewport: the docked panel is hidden, so the queue opens the
  // monitor modal (the same widget the mobile navbar uses).
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(FsNodeList.prototype, "load").mockImplementation(function load() {
    /* eslint-disable no-invalid-this -- `load` runs on the list instance */
    Object.assign(this, {
      current: { id: null, name: "" },
      ancestors: [],
      elements: [],
      error: null,
    });
    /* eslint-enable no-invalid-this */
    return Promise.resolve();
  });
  vi.spyOn(m, "request").mockImplementation(() => Promise.resolve({
    id: "22222222-2222-2222-2222-222222222222",
    parent_id: null,
    name: "report (1).txt",
    type: "file",
  }));
  DashboardFsNodeList.current = { id: null, sorting: "default" };
  DashboardFsNodeList.ancestors = [];
  DashboardFsNodeList.elements = [];
  CopyManager.reset();
  root = document.createElement("div");
  document.body.appendChild(root);
  m.mount(root, Shell);
});

afterEach(async () => {
  while (isModalOpen()) {
    closeTopModal();
  }
  await flush();
  m.mount(root, null);
  document.body.innerHTML = "";
  CopyManager.reset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("copy flow", () => {
  it("hands the selection to the monitor and closes cleanly", async () => {
    showModal(CopyFsNodeModal, { selectedList: [NODE] });
    m.redraw.sync();
    await flush(50);
    m.redraw.sync();

    const form = document.querySelector(".modal form.has-validation");
    expect(form).not.toBeNull();
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await m.redraw();
    // Let the picker finish its fade-out (jsdom fires no transitionend).
    await flush(700);
    m.redraw.sync();

    // The picker is gone, the queue ran, and the monitor modal replaced it.
    expect(CopyManager.jobs).toHaveLength(1);
    expect(CopyManager.jobs[0].status).toBe("done");
    expect(document.querySelector(".upload-monitor__header--modal")).not.toBeNull();
    expect(count(".modal.d-block")).toBe(1);
    expect(count(".modal-backdrop")).toBe(1);
    expect(document.querySelector(".modal form.has-validation")).toBeNull();

    document.querySelector(".upload-monitor__header--modal .upload-monitor__close").click();
    await m.redraw();
    await flush(700);
    m.redraw.sync();

    expect(isModalOpen()).toBe(false);
    expect(count(".modal.d-block")).toBe(0);
    expect(count(".modal-backdrop")).toBe(0);
  });
});
