// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { navigateFsNode } from "@polyfile/core/components/FsNodeItemView";
import { readImageUrl } from "@polyfile/core/utils/imageViewerUrl";
import { API_V1_FSNODE, API_V1_FSNODE_BY_ID } from "../constants/endpoints";
import { DashboardFsNodeList } from "../services/DashboardFsNodeList";
import { loadDashboardRoute } from "../route";

const NODE_ID = "11111111-1111-1111-1111-111111111111";
const OTHER_NODE_ID = "22222222-2222-2222-2222-222222222222";

// The viewer must stay observable: no modal is mounted, the call itself is
// the assertion.
vi.mock("@polyfile/core/components/FsNodeItemView", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    navigateFsNode: vi.fn(),
  };
});

describe("loadDashboardRoute()", () => {
  beforeEach(() => {
    vi.spyOn(DashboardFsNodeList, "consumePendingPath").mockReturnValue(false);
    vi.spyOn(DashboardFsNodeList, "load").mockResolvedValue();
    DashboardFsNodeList.loadedRoutePath = null;
    DashboardFsNodeList.elements = [];
    window.history.replaceState(null, "", "/files/notes");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("skips the load when the route path is already loading by UUID", () => {
    DashboardFsNodeList.consumePendingPath.mockReturnValue(true);

    loadDashboardRoute("/folder");

    expect(DashboardFsNodeList.load).not.toHaveBeenCalled();
  });

  it("loads the bootstrapped node by UUID when the path matches", () => {
    loadDashboardRoute("/folder/", { path: "/folder", node_id: NODE_ID });

    expect(DashboardFsNodeList.load).toHaveBeenCalledWith(
      m.buildPathname(API_V1_FSNODE_BY_ID, { id: NODE_ID }),
      {},
    );
  });

  it("falls back to the path lookup when the bootstrap is for another path", () => {
    loadDashboardRoute("/other", { path: "/folder", node_id: NODE_ID });

    expect(DashboardFsNodeList.load).toHaveBeenCalledWith(
      API_V1_FSNODE,
      { path: "/other" },
    );
  });

  it("falls back to the path lookup without a bootstrap", () => {
    loadDashboardRoute("/folder");

    expect(DashboardFsNodeList.load).toHaveBeenCalledWith(
      API_V1_FSNODE,
      { path: "/folder" },
    );
  });

  it("skips the load when the route path is already listed", () => {
    // Browser Back from the image viewer re-resolves the same route.
    DashboardFsNodeList.loadedRoutePath = "/folder";

    loadDashboardRoute("/folder");

    expect(DashboardFsNodeList.load).not.toHaveBeenCalled();
  });

  it("re-lists when the route path changed", () => {
    DashboardFsNodeList.loadedRoutePath = "/folder";

    loadDashboardRoute("/other");

    expect(DashboardFsNodeList.load).toHaveBeenCalledWith(
      API_V1_FSNODE,
      { path: "/other" },
    );
  });

  describe("deep link ?image=", () => {
    const imageNode = () => ({
      id: NODE_ID,
      type: "file",
      mime_type: "image/png",
      name: "img.png",
    });

    it("opens the listed file after the load settles", async () => {
      window.history.replaceState(null, "", `/files/notes?image=${NODE_ID}`);
      DashboardFsNodeList.elements = [imageNode()];

      loadDashboardRoute("/folder", null, NODE_ID);

      await vi.waitFor(() => expect(navigateFsNode).toHaveBeenCalledTimes(1));
      expect(navigateFsNode).toHaveBeenCalledWith(
        DashboardFsNodeList.elements[0],
        null,
        DashboardFsNodeList,
        null,
      );
    });

    it("opens the deep-linked file without re-listing an already listed path", () => {
      DashboardFsNodeList.loadedRoutePath = "/folder";
      window.history.replaceState(null, "", `/files/notes?image=${NODE_ID}`);
      DashboardFsNodeList.elements = [imageNode()];

      loadDashboardRoute("/folder", null, NODE_ID);

      expect(DashboardFsNodeList.load).not.toHaveBeenCalled();
      expect(navigateFsNode).toHaveBeenCalledTimes(1);
    });

    it("drops the param when the node is not in the listing", async () => {
      window.history.replaceState(null, "", `/files/notes?image=${NODE_ID}`);

      loadDashboardRoute("/folder", null, NODE_ID);

      await vi.waitFor(() => expect(readImageUrl()).toBeNull());
      expect(navigateFsNode).not.toHaveBeenCalled();
    });

    it("drops the param for a node that is not viewer media", async () => {
      window.history.replaceState(null, "", `/files/notes?image=${NODE_ID}`);
      DashboardFsNodeList.elements = [{ id: NODE_ID, type: "file", mime_type: "application/pdf" }];

      loadDashboardRoute("/folder", null, NODE_ID);

      await vi.waitFor(() => expect(readImageUrl()).toBeNull());
      expect(navigateFsNode).not.toHaveBeenCalled();
    });

    it("skips restoration when navigation moved the URL while loading", async () => {
      window.history.replaceState(null, "", `/files/notes?image=${NODE_ID}`);
      DashboardFsNodeList.elements = [imageNode()];

      loadDashboardRoute("/folder", null, NODE_ID);
      // A click navigated before the listing finished loading.
      window.history.replaceState(
        null, "", `/files/notes?image=${OTHER_NODE_ID}`,
      );

      await vi.waitFor(() => expect(DashboardFsNodeList.load).toHaveBeenCalledTimes(1));
      await Promise.resolve();

      expect(navigateFsNode).not.toHaveBeenCalled();
      // The param belongs to the new navigation, not to a stale restore.
      expect(readImageUrl()).toBe(OTHER_NODE_ID);
    });
  });
});