import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { API_V1_FSNODE_COPY } from "../../constants/endpoints";
import { DashboardFsNodeList } from "../DashboardFsNodeList";
import { Quota } from "../Quota";
import { CopyManager } from "../CopyManager";

const TARGET_ID = "11111111-1111-1111-1111-111111111111";
const OTHER_TARGET_ID = "22222222-2222-2222-2222-222222222222";

const node = (id, name, type = "file") => ({ id, name, type });
const NODE_A = node("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "a.txt");
const NODE_B = node("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", "b.txt");

const copyUrl = (nodeId) => m.buildPathname(
  API_V1_FSNODE_COPY,
  { id: nodeId },
);

const copyResponse = (job, name = "copy") => ({
  id: `${job.nodeId}-copy`,
  parent_id: job.parentId,
  name,
  type: "file",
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

const allDone = () => vi.waitFor(() => {
  expect(CopyManager.jobs.every((job) => job.status === "done")).toBe(true);
});

/** A request that never settles, for in-flight queue snapshots. */
const never = () => deferred().promise;

describe("CopyManager", () => {
  beforeEach(() => {
    CopyManager.reset();
    Quota.reset();
    DashboardFsNodeList.current = { id: TARGET_ID, sorting: "default" };
    DashboardFsNodeList.ancestors = [];
    DashboardFsNodeList.elements = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    CopyManager.reset();
    Quota.reset();
  });

  it("copies nodes one at a time through the single-node endpoint", async () => {
    const request = vi.spyOn(m, "request").mockImplementation(
      (url, options) => Promise.resolve(copyResponse(
        {
          nodeId: url.split("/").at(-2),
          parentId: options.body.parent_id,
        },
        url.includes(NODE_A.id) ? "a.txt" : "b.txt",
      )),
    );

    CopyManager.enqueue([NODE_A, NODE_B], TARGET_ID);
    await allDone();

    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      copyUrl(NODE_A.id),
      copyUrl(NODE_B.id),
    ]);
    expect(request.mock.calls[0][1].body).toEqual({ parent_id: TARGET_ID });
    expect(DashboardFsNodeList.elements.map((item) => item.name)).toEqual([
      "a.txt", "b.txt",
    ]);
  });

  it("ignores duplicate ids in one selection", () => {
    vi.spyOn(m, "request").mockImplementation(
      () => never(),
    );

    CopyManager.enqueue([NODE_A, { ...NODE_A }], TARGET_ID);

    expect(CopyManager.jobs).toHaveLength(1);
  });

  it("reports progress by item, not by bytes", () => {
    vi.spyOn(m, "request").mockImplementation(() => never());

    CopyManager.enqueue([NODE_A, NODE_B], TARGET_ID);

    expect(CopyManager.status).toBe("working");
    expect(CopyManager.totalCount).toBe(2);
    expect(CopyManager.currentIndex).toBe(1);
    expect(CopyManager.progressText).toBe("0% · item 1 of 2 items");
    // Copy jobs have no byte size, so the monitor hides the size line.
    expect(CopyManager.jobs[0].size).toBeNull();
  });

  it("shows the completed item count and 100% once the queue is done", async () => {
    vi.spyOn(m, "request").mockImplementation(
      (url) => Promise.resolve(copyResponse({ nodeId: url, parentId: null })),
    );

    CopyManager.enqueue([NODE_A, NODE_B], null);
    await allDone();

    expect(CopyManager.status).toBe("done");
    expect(CopyManager.percent).toBe(100);
    expect(CopyManager.progressText).toBe("100% · item 2 of 2 items");
  });

  it("pauses on the first error and resumes after retry", async () => {
    const request = vi.spyOn(m, "request")
      .mockRejectedValueOnce(requestError(0))
      .mockImplementation((url) => Promise.resolve(copyResponse({
        nodeId: url, parentId: null,
      })));

    CopyManager.enqueue([NODE_A, NODE_B], null);
    await vi.waitFor(() => {
      expect(CopyManager.status).toBe("failed");
    });

    expect(CopyManager.jobs[1].status).toBe("queued");
    expect(request).toHaveBeenCalledTimes(1);
    expect(CopyManager.jobs[0].error.retryable).toBe(true);

    CopyManager.retry(CopyManager.jobs[0]);
    await allDone();

    expect(request).toHaveBeenCalledTimes(3);
  });

  it("skips a failed item and continues with the rest", async () => {
    vi.spyOn(m, "request")
      .mockRejectedValueOnce(requestError(500))
      .mockImplementation((url) => Promise.resolve(copyResponse({
        nodeId: url, parentId: null,
      })));

    CopyManager.enqueue([NODE_A, NODE_B], null);
    await vi.waitFor(() => {
      expect(CopyManager.status).toBe("failed");
    });

    CopyManager.skip(CopyManager.jobs[0]);

    await vi.waitFor(() => {
      expect(CopyManager.jobs).toHaveLength(1);
      expect(CopyManager.jobs[0].status).toBe("done");
    });
  });

  it("does not retry an error the server would reject again", async () => {
    const request = vi.spyOn(m, "request")
      .mockRejectedValue(requestError(403, { detail: "Forbidden" }));

    CopyManager.enqueue([NODE_A], null);
    await vi.waitFor(() => {
      expect(CopyManager.status).toBe("failed");
    });

    CopyManager.retry(CopyManager.jobs[0]);

    expect(CopyManager.jobs[0].status).toBe("error");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("stops the queue without aborting the copy in flight", async () => {
    const first = deferred();
    const request = vi.spyOn(m, "request")
      .mockImplementationOnce(() => first.promise)
      .mockImplementation((url) => Promise.resolve(copyResponse({
        nodeId: url, parentId: null,
      })));

    CopyManager.enqueue([NODE_A, NODE_B], null);
    CopyManager.cancelAll();

    expect(CopyManager.jobs[0].status).toBe("copying");
    expect(CopyManager.jobs[1].status).toBe("canceled");
    expect(CopyManager.status).toBe("working");

    first.resolve(copyResponse({ nodeId: NODE_A.id, parentId: null }));
    await vi.waitFor(() => {
      expect(CopyManager.status).toBe("stopped");
    });

    // The in-flight copy finished; the queued one was never sent.
    expect(request).toHaveBeenCalledTimes(1);
    expect(CopyManager.jobs[0].status).toBe("done");
  });

  it("keeps successful copies when the dashboard shows another folder", async () => {
    vi.spyOn(m, "request").mockImplementation(
      (url) => Promise.resolve(copyResponse({ nodeId: url, parentId: OTHER_TARGET_ID })),
    );
    const addFsNode = vi.spyOn(DashboardFsNodeList, "addFsNode");

    CopyManager.enqueue([NODE_A], OTHER_TARGET_ID);
    await allDone();

    expect(addFsNode).not.toHaveBeenCalled();
  });

  it("queues a fresh batch after the previous one finished", async () => {
    vi.spyOn(m, "request").mockImplementation(
      (url) => Promise.resolve(copyResponse({ nodeId: url, parentId: null })),
    );

    CopyManager.enqueue([NODE_A], null);
    await allDone();
    CopyManager.enqueue([NODE_B], null);
    await allDone();

    expect(CopyManager.jobs).toHaveLength(1);
    expect(CopyManager.jobs[0].nodeId).toBe(NODE_B.id);
  });

  it("retries a failed item after the queue was stopped", async () => {
    const request = vi.spyOn(m, "request")
      .mockRejectedValueOnce(requestError(0))
      .mockImplementation((url) => Promise.resolve(copyResponse({
        nodeId: url, parentId: null,
      })));

    CopyManager.enqueue([NODE_A, NODE_B], null);
    await vi.waitFor(() => {
      expect(CopyManager.status).toBe("failed");
    });

    CopyManager.cancelAll();
    expect(CopyManager.jobs[1].status).toBe("canceled");
    expect(CopyManager.status).toBe("failed");

    // Retry lifts the stop, so the item runs even though the queue was halted.
    CopyManager.retry(CopyManager.jobs[0]);
    await vi.waitFor(() => {
      expect(CopyManager.jobs[0].status).toBe("done");
    });

    expect(request).toHaveBeenCalledTimes(2);
    expect(CopyManager.status).toBe("done");
    expect(CopyManager.percent).toBe(100);
  });
});
