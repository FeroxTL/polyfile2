import { beforeEach, describe, expect, it, vi } from "vitest";

import { CopyManager } from "../CopyManager";
import { MoveManager } from "../MoveManager";
import { UploadManager } from "../UploadManager";
import { collapseFinishedQueues } from "../queueStack";
import { closeTopModal, showModal } from "@polyfile/core/ui-kit/modal";

// Importing route.js registers the modal-open hook, exactly like index.js does.
import "../../route";

describe("collapseFinishedQueues()", () => {
  beforeEach(() => {
    CopyManager.reset();
    MoveManager.reset();
    UploadManager.reset();
  });

  it("collapses a finished queue and leaves one still working open", () => {
    CopyManager.visible = true;
    CopyManager.jobs = [{ id: "copy-1", status: "done" }];
    UploadManager.visible = true;
    UploadManager.jobs = [{ id: "upload-1", status: "uploading" }];

    collapseFinishedQueues();

    expect(CopyManager.collapsed).toBe(true);
    expect(UploadManager.collapsed).toBe(false);
  });

  it("keeps a queue with errors expanded so Retry/Skip stay reachable", () => {
    MoveManager.visible = true;
    MoveManager.jobs = [
      { id: "move-1", status: "done" },
      { id: "move-2", status: "error", error: null },
    ];

    collapseFinishedQueues();

    expect(MoveManager.collapsed).toBe(false);
  });

  it("does not flip a queue the user already collapsed by hand", () => {
    CopyManager.visible = true;
    CopyManager.collapsed = true;
    CopyManager.jobs = [{ id: "copy-1", status: "done" }];

    collapseFinishedQueues();

    expect(CopyManager.collapsed).toBe(true);
  });

  it("ignores queues the user cannot see", () => {
    UploadManager.jobs = [{ id: "upload-1", status: "done" }];

    collapseFinishedQueues();

    expect(UploadManager.visible).toBe(false);
    expect(UploadManager.collapsed).toBe(false);
  });
});

describe("wiring into modal opening (route.js registers the hook)", () => {
  beforeEach(() => {
    CopyManager.reset();
    MoveManager.reset();
    UploadManager.reset();
  });

  it("collapses a finished upload queue when the dashboard opens a modal", () => {
    UploadManager.visible = true;
    UploadManager.jobs = [{ id: "upload-1", status: "done" }];

    // Animations disabled via a window stub: closeTopModal() detaches at once.
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
    try {
      showModal(() => null);

      expect(UploadManager.collapsed).toBe(true);

      closeTopModal();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});