// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { FavoriteList } from "../../services/FavoriteList";
import { FavoriteSection } from "../FavoriteSection";

vi.mock("../../utils/navigateToFsNode", () => ({
  navigateToFsNode: vi.fn(),
}));

import { navigateToFsNode } from "../../utils/navigateToFsNode";

const FAVORITE_A = {
  id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  fs_node: { id: "11111111-1111-1111-1111-111111111111", name: "alpha.txt", type: "file" },
  created_at: "2026-01-01T00:00:00Z",
};

const FAVORITE_B = {
  id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
  fs_node: { id: "22222222-2222-2222-2222-222222222222", name: "beta", type: "directory" },
  created_at: "2026-01-02T00:00:00Z",
};

let root = null;

const render = () => {
  root = document.createElement("div");
  document.body.appendChild(root);
  m.render(root, m(FavoriteSection));
  return root;
};

const toggleHeader = (element) => {
  const header = element.querySelector("button[aria-controls='favorites-list']");
  header.click();
  m.render(root, m(FavoriteSection));
  return root;
};

const resetFavoriteList = () => {
  FavoriteList.items = [];
  FavoriteList.isLoaded = true;
  FavoriteList.isLoading = false;
  FavoriteList.error = null;
};

const createLocalStorageMock = () => {
  const data = {};
  return {
    data,
    storage: {
      getItem: (key) => data[key] ?? null,
      setItem: (key, value) => { data[key] = String(value); },
      removeItem: (key) => { delete data[key]; },
    },
  };
};

afterEach(() => {
  vi.restoreAllMocks();
  root?.remove();
});

describe("FavoriteSection rendering", () => {
  let localStorageData = {};

  beforeEach(() => {
    const { data, storage } = createLocalStorageMock();
    localStorageData = data;
    vi.stubGlobal("localStorage", storage);
    resetFavoriteList();
  });

  it("renders the header with label and count", () => {
    FavoriteList.items = [FAVORITE_A, FAVORITE_B];

    const element = render();

    expect(element.textContent).toContain("Favorites");
    expect(element.textContent).toContain("2");
  });

  it("renders a loading state before the first load", () => {
    FavoriteList.isLoaded = false;
    FavoriteList.isLoading = true;

    const element = render();

    expect(element.textContent).toContain("Loading");
  });

  it("renders an empty state", () => {
    FavoriteList.items = [];

    const element = render();

    expect(element.textContent).toContain("No favorites yet");
  });

  it("renders an error state with a retry button", () => {
    FavoriteList.error = new Error("boom");
    const loadSpy = vi.spyOn(FavoriteList, "load").mockResolvedValue([]);

    const element = render();
    const retryButton = Array.from(element.querySelectorAll("button"))
      .find((button) => button.textContent.includes("Retry"));

    expect(element.textContent).toContain("Could not load favorites");
    expect(retryButton).not.toBeUndefined();

    retryButton.click();
    expect(loadSpy).toHaveBeenCalledTimes(1);
  });

  it("renders the favorite list with names and remove buttons", () => {
    FavoriteList.items = [FAVORITE_A, FAVORITE_B];

    const element = render();
    const listItems = element.querySelectorAll("#favorites-list li.nav-item");

    expect(listItems.length).toBe(2);
    expect(element.textContent).toContain("alpha.txt");
    expect(element.textContent).toContain("beta");
  });

  it("restores the collapsed state from localStorage", () => {
    localStorageData["polyfile:favorites:collapsed"] = "1";
    FavoriteList.items = [FAVORITE_A];

    const element = render();

    expect(element.querySelector("#favorites-list")).toBeNull();
  });
});

describe("FavoriteSection interactions", () => {
  let localStorageData = {};

  beforeEach(() => {
    const { data, storage } = createLocalStorageMock();
    localStorageData = data;
    vi.stubGlobal("localStorage", storage);
    resetFavoriteList();
  });

  it("navigates to the node when a favorite is clicked", () => {
    FavoriteList.items = [FAVORITE_A];

    const element = render();
    const link = element.querySelector("#favorites-list a");
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(event);

    expect(navigateToFsNode).toHaveBeenCalledWith(FAVORITE_A.fs_node);
  });

  it("removes a favorite when the remove button is clicked", () => {
    FavoriteList.items = [FAVORITE_A];
    const toggleSpy = vi.spyOn(FavoriteList, "toggle").mockResolvedValue({ favorited: false, favorite: null });

    const element = render();
    const removeButton = element.querySelector("#favorites-list button[aria-label='Remove from favorites']");
    removeButton.click();

    expect(toggleSpy).toHaveBeenCalledWith(FAVORITE_A.fs_node);
  });

  it("toggles collapse and persists the state", () => {
    FavoriteList.items = [FAVORITE_A];

    const element = render();
    expect(element.querySelector("#favorites-list")).not.toBeNull();

    const collapsed = toggleHeader(element);
    expect(collapsed.querySelector("#favorites-list")).toBeNull();
    expect(localStorageData["polyfile:favorites:collapsed"]).toBe("1");

    const expanded = toggleHeader(collapsed);
    expect(expanded.querySelector("#favorites-list")).not.toBeNull();
    expect(localStorageData["polyfile:favorites:collapsed"]).toBe("0");
  });
});
