import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { AUTO_LOAD_MAX_ELEMENTS } from "../../services/FsNodeList";
import { FsNodeListEmptyView, FsNodeListView } from "../FsNodeListView";
import { FsNodeItemView } from "../FsNodeItemView";
import { FsNodeGridItemView } from "../FsNodeGridItemView";
import { FsNodeSortControl } from "../FsNodeSortControl";

class FakeIntersectionObserver {
  static instances = [];

  constructor(callback) {
    this.callback = callback;
    this.observed = [];
    this.disconnected = false;
    FakeIntersectionObserver.instances.push(this);
  }

  observe(element) {
    this.observed.push(element);
  }

  unobserve(element) {
    this.observed = this.observed.filter((item) => item !== element);
  }

  disconnect() {
    this.disconnected = true;
  }
}

const makeList = (overrides = {}) => ({
  elements: [],
  current: { id: null, name: "" },
  ancestors: [],
  error: null,
  is_loading: false,
  has_error: false,
  hasMore: false,
  isLoadingMore: false,
  loadMoreError: null,
  sort: "name",
  order: "asc",
  loadMore: vi.fn().mockResolvedValue(),
  ...overrides,
});

const makeView = (list) => new FsNodeListView({
  attrs: { fsnodeList: list, navigationHandler: () => null },
});

/**
 * Find the vnode of the listbox container (list or grid) in a rendered tree.
 *
 * @param {Object} rendered - Rendered vnode tree.
 * @returns {Object|null} The container vnode, or null when absent.
 */
const findListbox = (rendered) => {
  const walk = (node) => {
    if (node === null || typeof node !== "object") {
      return null;
    }
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = walk(child);
        if (found !== null) {
          return found;
        }
      }
      return null;
    }
    if (node.attrs && node.attrs.role === "listbox") {
      return node;
    }
    return walk(node.children);
  };
  return walk(rendered);
};

/**
 * Find the sort control vnode in a rendered tree, if any.
 *
 * @param {Object} rendered - Rendered vnode tree.
 * @returns {Object|null} The sort control vnode, or null when absent.
 */
const findSortControl = (rendered) => {
  const walk = (node) => {
    if (node === null || typeof node !== "object") {
      return null;
    }
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = walk(child);
        if (found !== null) {
          return found;
        }
      }
      return null;
    }
    if (node.tag === FsNodeSortControl) {
      return node;
    }
    return walk(node.children);
  };
  return walk(rendered);
};

const collectStrings = (node, result = []) => {
  if (node === null || typeof node === "undefined" || typeof node === "boolean") {
    return result;
  }
  if (Array.isArray(node)) {
    node.forEach((child) => collectStrings(child, result));
    return result;
  }
  if (typeof node === "string" || typeof node === "number") {
    result.push(String(node));
    return result;
  }
  if (typeof node === "object") {
    collectStrings(node.children, result);
  }
  return result;
};

const node = (id, name) => ({
  id,
  name,
  type: "file",
  parent_id: "parent",
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  FakeIntersectionObserver.instances = [];
});

beforeEach(() => {
  // Redraw scheduling is only meaningful for a mounted Mithril app.
  vi.spyOn(m, "redraw").mockImplementation(() => null);
});

describe("FsNodeListView infinite scroll", () => {
  it("loads the next page while the sentinel is visible", async () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const list = makeList({ elements: [node("1", "a.txt")], hasMore: true });
    const view = makeView(list);

    view.observeSentinel({});
    FakeIntersectionObserver.instances[0].callback([{ isIntersecting: true }]);

    await vi.waitFor(() => expect(list.loadMore).toHaveBeenCalledTimes(1));
  });

  it("stops auto-loading at the rendered-rows cap", async () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const list = makeList({
      elements: Array.from({ length: AUTO_LOAD_MAX_ELEMENTS }, (_, index) => node(String(index), `${index}.txt`)),
      hasMore: true,
    });
    const view = makeView(list);

    expect(view.canAutoLoad()).toBe(false);

    await view.loadNextPage();

    expect(list.loadMore).not.toHaveBeenCalled();
  });

  it("does not auto-load while a page request is in flight", () => {
    const list = makeList({ elements: [node("1", "a.txt")], hasMore: true, isLoadingMore: true });

    expect(makeView(list).canAutoLoad()).toBe(false);
  });

  it("does not auto-load after a page request failed", () => {
    const list = makeList({
      elements: [node("1", "a.txt")],
      hasMore: true,
      loadMoreError: { code: 500 },
    });

    expect(makeView(list).canAutoLoad()).toBe(false);
  });

  it("shows the Load more button after reaching the cap", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const list = makeList({
      elements: Array.from({ length: AUTO_LOAD_MAX_ELEMENTS }, (_, index) => node(String(index), `${index}.txt`)),
      hasMore: true,
    });

    const rendered = makeView(list).view({ attrs: {} });

    expect(collectStrings(rendered)).toContain("Load more");
  });

  it("shows only the Load more button after a page error", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const list = makeList({
      elements: [node("1", "a.txt")],
      hasMore: true,
      loadMoreError: { code: 500 },
    });

    const rendered = makeView(list).view({ attrs: {} });
    const strings = collectStrings(rendered);

    expect(strings).toContain("Load more");
    // TODO(Toasts): the error text is intentionally not rendered yet.
    expect(strings.join(" ")).not.toContain("500");
  });

  it("shows the sentinel instead of the button while auto-loading is possible", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const list = makeList({ elements: [node("1", "a.txt")], hasMore: true });

    const rendered = makeView(list).view({ attrs: {} });

    expect(collectStrings(rendered)).not.toContain("Load more");
  });

  it("renders the empty state only when the listing is complete", () => {
    const emptyComplete = makeList({ elements: [], hasMore: false });
    const emptyWithMore = makeList({ elements: [], hasMore: true });
    const isEmptyState = (candidate) => {
      if (candidate === null || typeof candidate === "undefined" || typeof candidate === "boolean") {
        return false;
      }
      if (Array.isArray(candidate)) {
        return candidate.some(isEmptyState);
      }
      if (typeof candidate !== "object") {
        return false;
      }
      return candidate.tag === FsNodeListEmptyView || isEmptyState(candidate.children);
    };

    expect(isEmptyState(makeView(emptyComplete).view({ attrs: {} }))).toBe(true);
    expect(isEmptyState(makeView(emptyWithMore).view({ attrs: {} }))).toBe(false);
  });

  it("passes the sort control to the listing header", () => {
    const list = makeList({ sort: "size", order: "desc" });
    const rendered = makeView(list).view({ attrs: {} });

    // The first child is the sort control component.
    expect(rendered.children[0].attrs.fsnodeList).toBe(list);
  });

  it("passes the trailing slot to the sort control", () => {
    const trailing = m("div", "trailing");
    const rendered = makeView(makeList()).view({ attrs: { sortControlTrailing: trailing } });

    expect(findSortControl(rendered).attrs.trailing).toBe(trailing);
  });
});

describe("FsNodeListView view modes", () => {
  const oneItem = makeList({ elements: [node("1", "a.txt")] });

  it("renders a list of item rows by default", () => {
    const container = findListbox(makeView(oneItem).view({ attrs: {} }));

    expect(container.tag).toBe("ul");
    expect(container.children[0].tag).toBe(FsNodeItemView);
  });

  it("marks the table view mode with a compact container", () => {
    const container = findListbox(makeView(oneItem).view({ attrs: { viewMode: "table" } }));

    expect(container.tag).toBe("ul");
    expect(container.attrs.className).toContain("fsnode-table");
    expect(container.children[0].tag).toBe(FsNodeItemView);
  });

  it("renders tile view modes in a width-proportional grid", () => {
    const container = findListbox(makeView(oneItem).view({ attrs: { viewMode: "icons" } }));

    expect(container.tag).toBe("div");
    expect(container.attrs.className).toContain("fsnode-grid");
    expect(container.attrs.className).toContain("fsnode-grid--icons");
    // No Bootstrap row/row-cols: `.fsnode-grid` fills the container width via CSS.
    expect(container.attrs.className).not.toContain("row-cols");
    expect(container.children[0].tag).toBe(FsNodeGridItemView);
  });

  it("hides the sort control when showSortControl is false", () => {
    const rendered = makeView(oneItem).view({ attrs: { showSortControl: false } });

    expect(findSortControl(rendered)).toBeNull();
  });

  it("keeps the sort control by default", () => {
    const rendered = makeView(oneItem).view({ attrs: {} });

    expect(findSortControl(rendered)).not.toBeNull();
  });
});
