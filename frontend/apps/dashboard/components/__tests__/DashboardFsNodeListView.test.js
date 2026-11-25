import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FavoriteList } from "../../services/FavoriteList";
import { DashboardFsNodeListView } from "../DashboardFsNodeListView";

const createListView = () => new DashboardFsNodeListView({
  attrs: {
    fsnodeList: {
      current: { name: "" },
      elements: [],
      selectFsNode: vi.fn(),
    },
    navigationHandler: vi.fn(),
  },
});

const renderShareAction = ({
  share = { id: "token", url: "https://example.com/s/token/" },
  onShareClick = vi.fn(),
} = {}) => {
  const fsNode = {
    id: "11111111-1111-1111-1111-111111111111",
    name: "file.txt",
    type: "file",
    share,
  };
  const vnode = { attrs: { onShareClick } };
  const attrs = createListView().childViewAttrs(vnode, fsNode);

  return {
    action: attrs.renderActions(fsNode),
    fsNode,
    onShareClick,
  };
};

const renderFavoriteAction = ({ favorited = false } = {}) => {
  const fsNode = {
    id: "11111111-1111-1111-1111-111111111111",
    name: "file.txt",
    type: "file",
    share: null,
  };
  FavoriteList.items = favorited
    ? [{ fs_node: fsNode }]
    : [];
  const vnode = { attrs: { onShareClick: vi.fn() } };
  const attrs = createListView().childViewAttrs(vnode, fsNode);

  return {
    action: attrs.renderLeadingActions(fsNode),
    fsNode,
  };
};

beforeEach(() => {
  FavoriteList.items = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

const getIcon = (action) => (Array.isArray(action.children) ? action.children[0] : action.children);

describe("DashboardFsNodeListView favorite action", () => {
  it("renders an outlined star for a non-favorited node", () => {
    const { action } = renderFavoriteAction({ favorited: false });

    expect(action).toBeTruthy();
    expect(action.attrs.title).toBe("Add to favorites");
    expect(getIcon(action).attrs.className).toContain("fa-regular");
    expect(getIcon(action).attrs.className).toContain("fa-star");
  });

  it("renders a solid star for a favorited node", () => {
    const { action } = renderFavoriteAction({ favorited: true });

    expect(action.attrs.title).toBe("Remove from favorites");
    expect(getIcon(action).attrs.className).toBe("fa fa-star");
  });

  it("toggles the favorite without selecting or navigating the node", () => {
    const { action, fsNode } = renderFavoriteAction();
    const toggleSpy = vi.spyOn(FavoriteList, "toggle").mockResolvedValue({ favorited: true, favorite: null });
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };

    action.attrs.onclick(event);

    expect(toggleSpy).toHaveBeenCalledWith(fsNode);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopPropagation).toHaveBeenCalled();
  });
});

describe("DashboardFsNodeListView share action", () => {
  it("renders a share button for a shared node", () => {
    const { action } = renderShareAction();

    expect(action).toBeTruthy();
    expect(action.attrs.title).toBe("Open share link");
  });

  it("does not render a share button when there is no active share", () => {
    const { action } = renderShareAction({ share: null });

    expect(action).toBeNull();
  });

  it("does not render a share button without an onShareClick handler", () => {
    const { action } = renderShareAction({ onShareClick: null });

    expect(action).toBeNull();
  });

  it("opens the share modal without selecting or navigating the node", () => {
    const { action, fsNode, onShareClick } = renderShareAction();
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };

    action.attrs.onclick(event);

    expect(onShareClick).toHaveBeenCalledWith(fsNode);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopPropagation).toHaveBeenCalled();
  });
});
