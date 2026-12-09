import { beforeEach, describe, expect, it } from "vitest";

import { CopyManager } from "../CopyManager";
import { MoveManager } from "../MoveManager";
import { UploadManager } from "../UploadManager";
import { collapseFinishedQueues } from "../queueStack";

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