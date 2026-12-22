import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../services/UploadManager", () => ({
  UploadManager: {
    enqueueFiles: vi.fn(),
  },
}));

vi.mock("../../modals/UploadMonitor", () => ({
  UploadMonitorModal: { name: "UploadMonitorModal" },
  isDockedMonitorVisible: vi.fn(() => true),
}));

vi.mock("@polyfile/core/ui-kit/modal", async () => {
  const actual = await vi.importActual("@polyfile/core/ui-kit/modal");
  return { ...actual, showModal: vi.fn() };
});

import { UploadManager } from "../../services/UploadManager";
import { DashboardFsNodeList } from "../../services/DashboardFsNodeList";
import { isDockedMonitorVisible, UploadMonitorModal } from "../../modals/UploadMonitor";
import { showModal } from "@polyfile/core/ui-kit/modal";
import { uploadFile } from "../Uploader";

const PARENT_ID = "11111111-1111-1111-1111-111111111111";

const createEvent = (fileNames) => ({
  target: {
    files: fileNames.map((name) => ({ name })),
    value: "selected-file",
  },
});

describe("Uploader.uploadFile()", () => {
  beforeEach(() => {
    DashboardFsNodeList.current = { id: PARENT_ID };
    vi.mocked(UploadManager.enqueueFiles).mockClear();
    // Desktop by default: the docked panel is on screen, no modal needed.
    vi.mocked(isDockedMonitorVisible).mockReturnValue(true);
    vi.mocked(showModal).mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hands the selected files to the upload queue with the current parent", () => {
    const event = createEvent(["report.pdf"]);

    uploadFile(event);

    expect(UploadManager.enqueueFiles).toHaveBeenCalledWith(
      [{ name: "report.pdf" }],
      PARENT_ID,
    );
    expect(event.target.value).toBe("");
  });

  it("uploads into the shared folder link the user is browsing", () => {
    // The listing current node is the alias; its id goes to the backend,
    // which dereferences it to the owner's target directory.
    DashboardFsNodeList.current = {
      id: "aaaaaaaa-1111-1111-1111-111111111111",
      name: "S",
      type: "symlink",
    };
    const event = createEvent(["report.pdf"]);

    uploadFile(event);

    expect(UploadManager.enqueueFiles).toHaveBeenCalledWith(
      [{ name: "report.pdf" }],
      "aaaaaaaa-1111-1111-1111-111111111111",
    );
  });

  it("captures the virtual root when there is no current node", () => {    DashboardFsNodeList.current = null;
    const event = createEvent(["report.pdf"]);

    uploadFile(event);

    expect(UploadManager.enqueueFiles).toHaveBeenCalledWith(
      [{ name: "report.pdf" }],
      null,
    );
  });

  it("does nothing when the input has no files", () => {
    const event = createEvent([]);

    uploadFile(event);

    expect(UploadManager.enqueueFiles).not.toHaveBeenCalled();
    expect(showModal).not.toHaveBeenCalled();
  });

  it("opens the monitor modal on mobile, where the docked panel is hidden", () => {
    vi.mocked(isDockedMonitorVisible).mockReturnValue(false);

    uploadFile(createEvent(["report.pdf"]));

    expect(showModal).toHaveBeenCalledWith(UploadMonitorModal, { manager: UploadManager });
  });

  it("leaves the queue in the docked panel on desktop", () => {
    vi.mocked(isDockedMonitorVisible).mockReturnValue(true);

    uploadFile(createEvent(["report.pdf"]));

    expect(showModal).not.toHaveBeenCalled();
  });
});
