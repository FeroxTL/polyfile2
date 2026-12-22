import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { API_V1_FSNODE_BY_ID } from "../../constants/endpoints";
import { DashboardFsNodeList } from "../DashboardFsNodeList";
import { MoveManager } from "../MoveManager";
import { Quota } from "../Quota";

const TARGET_ID = "11111111-1111-1111-1111-111111111111";
const CURRENT_FOLDER_ID = "22222222-2222-2222-2222-222222222222";

const node = (id, name, parentId = null) => ({ id, name, type: "file", parent_id: parentId });
const NODE_A = node("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "a.txt", CURRENT_FOLDER_ID);
const NODE_B = node("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", "b.txt");

const moveUrl = (nodeId) => m.buildPathname(API_V1_FSNODE_BY_ID, { id: nodeId });

// The backend reports the destination folder after the PATCH; that parent_id
// is all `moveFsNode` needs to update the in-memory list.
const moveResponse = (nodeId, parentId = TARGET_ID) => ({
  id: `${nodeId}-moved`,
  parent_id: parentId,
});

const requestError = (code, response = null) => Object.assign(
  new Error(`Request failed with ${code}`),
  { code, response },
);

const deferred = () => {
  let resolve = null;
  let reject = null;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

/** A request that never settles, for in-flight queue snapshots. */
const never = () => deferred().promise;

const allDone = () => vi.waitFor(() => {
  expect(MoveManager.jobs.every((job) => job.status === "done")).toBe(true);
});

describe("MoveManager", () => {
  beforeEach(() => {
    MoveManager.reset();
    Quota.reset();
    DashboardFsNodeList.current = { id: TARGET_ID, sorting: "default" };
    DashboardFsNodeList.ancestors = [];
    DashboardFsNodeList.elements = [];
    // The shared node constants are mutated by moveFsNode, so they are reset.
    NODE_A.parent_id = CURRENT_FOLDER_ID;
    NODE_B.parent_id = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    MoveManager.reset();
    Quota.reset();
  });

  it("moves nodes one at a time through the single-node endpoint", async () => {
    const request = vi.spyOn(m, "request").mockImplementation(
      (url) => Promise.resolve(moveResponse(url.split("/").at(-2))),
    );

    MoveManager.enqueue([NODE_A, NODE_B], TARGET_ID);
    await allDone();

    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      moveUrl(NODE_A.id),
      moveUrl(NODE_B.id),
    ]);
    // Every move is one PATCH carrying the destination folder.
    for (const [, options] of request.mock.calls) {
      expect(options.method).toBe("PATCH");
      expect(options.body).toEqual({ parent_id: TARGET_ID });
    }
  });

  it("ignores duplicate ids in one selection", () => {
    vi.spyOn(m, "request").mockImplementation(() => never());

    MoveManager.enqueue([NODE_A, { ...NODE_A }], TARGET_ID);

    expect(MoveManager.jobs).toHaveLength(1);
  });

  it("reports progress by item, not by bytes", () => {
    vi.spyOn(m, "request").mockImplementation(() => never());

    MoveManager.enqueue([NODE_A, NODE_B], TARGET_ID);

    expect(MoveManager.status).toBe("working");
    expect(MoveManager.totalCount).toBe(2);
    expect(MoveManager.currentIndex).toBe(1);
    expect(MoveManager.progressText).toBe("0% · item 1 of 2 items");
    // Move jobs have no byte size, so the monitor hides the size line.
    expect(MoveManager.jobs[0].size).toBeNull();
  });

  it("shows the completed item count and 100% once the queue is done", async () => {
    vi.spyOn(m, "request").mockImplementation(
      (url) => Promise.resolve(moveResponse(url.split("/").at(-2), null)),
    );

    MoveManager.enqueue([NODE_A, NODE_B], null);
    await allDone();

    expect(MoveManager.status).toBe("done");
    expect(MoveManager.percent).toBe(100);
    expect(MoveManager.progressText).toBe("100% · item 2 of 2 items");
  });

  it("pauses on the first error and resumes after retry", async () => {
    const request = vi.spyOn(m, "request")
      .mockRejectedValueOnce(requestError(0))
      .mockImplementation((url) => Promise.resolve(moveResponse(url.split("/").at(-2), null)));

    MoveManager.enqueue([NODE_A, NODE_B], null);
    await vi.waitFor(() => {
      expect(MoveManager.status).toBe("failed");
    });

    expect(MoveManager.jobs[1].status).toBe("queued");
    expect(request).toHaveBeenCalledTimes(1);
    // Network failures are retryable by the normalized error shape.
    expect(MoveManager.jobs[0].error.retryable).toBe(true);

    MoveManager.retry(MoveManager.jobs[0]);
    await allDone();

    expect(request).toHaveBeenCalledTimes(3);
  });

  it("does not retry an error the server would reject again", async () => {
    const request = vi.spyOn(m, "request")
      .mockRejectedValue(requestError(409, { detail: "Name clash" }));

    MoveManager.enqueue([NODE_A], null);
    await vi.waitFor(() => {
      expect(MoveManager.status).toBe("failed");
    });

    // A 409 destination clash would fail identically on retry.
    MoveManager.retry(MoveManager.jobs[0]);

    expect(MoveManager.jobs[0].status).toBe("error");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("skips a failed item and continues with the rest", async () => {
    vi.spyOn(m, "request")
      .mockRejectedValueOnce(requestError(500))
      .mockImplementation((url) => Promise.resolve(moveResponse(url.split("/").at(-2), null)));

    MoveManager.enqueue([NODE_A, NODE_B], null);
    await vi.waitFor(() => {
      expect(MoveManager.status).toBe("failed");
    });

    MoveManager.skip(MoveManager.jobs[0]);

    await vi.waitFor(() => {
      expect(MoveManager.jobs).toHaveLength(1);
      expect(MoveManager.jobs[0].status).toBe("done");
    });
  });

  it("stops the queue without aborting the move in flight", async () => {
    const first = deferred();
    const request = vi.spyOn(m, "request")
      .mockImplementationOnce(() => first.promise)
      .mockImplementation((url) => Promise.resolve(moveResponse(url.split("/").at(-2), null)));

    MoveManager.enqueue([NODE_A, NODE_B], null);
    MoveManager.cancelAll();

    expect(MoveManager.jobs[0].status).toBe("moving");
    expect(MoveManager.jobs[1].status).toBe("canceled");
    expect(MoveManager.status).toBe("working");

    first.resolve(moveResponse(NODE_A.id, null));
    await vi.waitFor(() => {
      expect(MoveManager.status).toBe("stopped");
    });

    // The in-flight move finished; the queued one was never sent.
    expect(request).toHaveBeenCalledTimes(1);
    expect(MoveManager.jobs[0].status).toBe("done");
  });

  it("removes a moved node from the listed folder after success", async () => {
    vi.spyOn(m, "request").mockImplementation(
      (url) => Promise.resolve(moveResponse(url.split("/").at(-2), TARGET_ID)),
    );
    // The node is listed in the folder currently shown; its destination differs.
    const listedNode = { ...NODE_A, selected: true };
    DashboardFsNodeList.elements = [listedNode];

    MoveManager.enqueue([listedNode], TARGET_ID);
    await allDone();

    expect(DashboardFsNodeList.elements).toEqual([]);
    expect(listedNode.selected).toBe(false);
  });

  it("keeps the node in place when it was already under the destination", async () => {
    // The backend echoes the parent the node already carries: a no-op move.
    vi.spyOn(m, "request").mockImplementation(
      (url) => Promise.resolve(moveResponse(url.split("/").at(-2), CURRENT_FOLDER_ID)),
    );
    const listedNode = { ...NODE_A, selected: true };
    DashboardFsNodeList.elements = [listedNode];

    MoveManager.enqueue([listedNode], CURRENT_FOLDER_ID);
    await allDone();

    expect(DashboardFsNodeList.elements).toEqual([listedNode]);
    expect(listedNode.selected).toBe(true);
  });

  it("queues a fresh batch after the previous one finished", async () => {
    vi.spyOn(m, "request").mockImplementation(
      (url) => Promise.resolve(moveResponse(url.split("/").at(-2), null)),
    );

    MoveManager.enqueue([NODE_A], null);
    await allDone();
    MoveManager.enqueue([NODE_B], null);
    await allDone();

    expect(MoveManager.jobs).toHaveLength(1);
    expect(MoveManager.jobs[0].nodeId).toBe(NODE_B.id);
  });

  it("resolves monitor phrases from the move catalog", () => {
    // The shared monitor renders every text through this method, so a missing
    // `kind: "move"` entry would break rendering, not just wording.
    expect(MoveManager.getMessage("working")).toBe("Moving");
  });
});
