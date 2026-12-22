// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { DashboardFsNodeList } from "../DashboardFsNodeList";
import { Quota } from "../Quota";
import { CopyManager } from "../CopyManager";

const TARGET_ID = "11111111-1111-1111-1111-111111111111";
const NODE_A = { id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", name: "a.txt", type: "file" };

describe("CopyManager CSRF", () => {
  beforeEach(() => {
    CopyManager.reset();
    Quota.reset();
    DashboardFsNodeList.current = { id: TARGET_ID, sorting: "default" };
    document.cookie = "csrftoken=TOKEN-123; path=/";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    CopyManager.reset();
    Quota.reset();
    document.cookie = "csrftoken=; path=/";
  });

  it("echoes the session CSRF token on the copy request", async () => {
    const request = vi.spyOn(m, "request").mockImplementation(
      (url, options) => Promise.resolve({
        id: `${NODE_A.id}-copy`,
        parent_id: options.body.parent_id,
        name: "a.txt",
        type: "file",
      }),
    );

    CopyManager.enqueue([NODE_A], TARGET_ID);
    await vi.waitFor(() => {
      expect(CopyManager.jobs[0].status).toBe("done");
    });

    // The copy endpoint enforces CSRF for session clients; a request without
    // the token would fail with 403 in the browser. The rest of the suite runs
    // in a node environment without cookies, so this file guards that path.
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1].headers?.["X-CSRFToken"]).toBe("TOKEN-123");
  });
});