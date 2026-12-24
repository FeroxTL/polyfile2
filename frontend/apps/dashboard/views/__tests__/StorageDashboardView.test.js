import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../components/DashboardShell", () => ({
  DashboardShell: { view: (vnode) => vnode.children },
}));
vi.mock("@polyfile/core/ui-kit/button", () => ({
  // A function component: m() accepts it without invoking the view, so the
  // vnode keeps its attrs/children for the tests to inspect.
  default: () => ({ tag: "button" }),
}));

import Button from "@polyfile/core/ui-kit/button";
import { DashboardFsNodeActionbarView } from "../../components/DashboardFsNodeActionbarView";
import { Quota } from "../../services/Quota";
import { StorageUsageList } from "../../services/StorageUsageList";
import { StorageDashboardView } from "../StorageDashboardView";

const FILE_A = "11111111-1111-1111-1111-111111111111";
const FILE_B = "22222222-2222-2222-2222-222222222222";

/** Render the view and return the resulting vnode tree. */
const render = (vnode) => StorageDashboardView.view(vnode);

/** Collect all text content of a vnode tree. */
const treeText = (tree) => JSON.stringify(tree);

/** Find every vnode matching a predicate, depth first (arrays included). */
const findAll = (tree, predicate) => {
  const found = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") {
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (predicate(node)) {
      found.push(node);
    }
    walk(node.children);
  };
  walk(tree);
  return found;
};

const makeVnode = () => ({ state: { service: StorageUsageList } });

/** Fake event for click handlers that call preventDefault/stopPropagation. */
const clickEvent = { preventDefault: vi.fn(), stopPropagation: vi.fn() };

beforeEach(() => {
  // The view renders the shared singleton service, so every test starts from
  // a clean slate.
  Quota.reset();
  StorageUsageList.results = [];
  StorageUsageList.selected.clear();
  StorageUsageList.anchorId = null;
  StorageUsageList.group = null;
  StorageUsageList.totals = { bytes: 0, files: 0 };
  StorageUsageList.byType = [];
  StorageUsageList.byState = [];
  StorageUsageList.nextCursor = null;
  StorageUsageList.isLoading = false;
  StorageUsageList.isLoadingMore = false;
  StorageUsageList.error = null;
  StorageUsageList.loadMoreError = null;
  vi.restoreAllMocks();
});

describe("StorageDashboardView", () => {
  it("loads the quota and the listing on init", () => {
    const loadQuota = vi.spyOn(Quota, "load").mockResolvedValue({});
    const loadList = vi.spyOn(StorageUsageList, "load").mockResolvedValue({});

    StorageDashboardView.oninit({ state: {} });

    expect(loadQuota).toHaveBeenCalledTimes(1);
    expect(loadList).toHaveBeenCalledTimes(1);
  });

  it("shows the page title and the 'not limited' quota line", () => {
    Quota.data = { enabled: true, limits: [] };
    StorageUsageList.results = [];

    const text = treeText(render(makeVnode()));

    expect(text).toContain("Storage management");
    expect(text).toContain("Storage is not limited.");
  });

  it("renders a quota line when the bytes limit is known", () => {
    Quota.data = { enabled: true, limits: [{ key: "bytes", used: 1024, limit: 4096 }] };
    StorageUsageList.results = [];

    const text = treeText(render(makeVnode()));

    expect(text).toContain("Storage management");
    // Unlimited wording only shows when there is no bytes entry.
    expect(text).not.toContain("Storage is not limited.");
  });

  it("renders the two breakdown bars and one list item per file", () => {
    StorageUsageList.results = [
      { id: FILE_A, name: "a.png", type: "file", size: 300 },
      { id: FILE_B, name: "b.txt", type: "file", size: 212 },
    ];
    StorageUsageList.byType = [
      { group: "images", label: "Images", bytes: 512, files: 1 },
      // Empty types are hidden from the bar and the legend.
      { group: "video", label: "Video", bytes: 0, files: 0 },
    ];
    StorageUsageList.byState = [
      { state: "active", label: "Active", bytes: 300, files: 1 },
      { state: "trash", label: "Trash", bytes: 212, files: 1 },
    ];

    const text = treeText(render(makeVnode()));

    expect(text).toContain("a.png");
    expect(text).toContain("b.txt");
    expect(text).toContain("By type");
    expect(text).toContain("By state");
    expect(text).toContain("Images");
    expect(text).not.toContain("Video");
  });

  it("badges pending and trashed files", () => {
    StorageUsageList.results = [
      { id: FILE_A, name: "a.png", type: "file", size: 10 },
      { id: FILE_B, name: "b.txt", type: "file", size: 20, state: "pending_purge" },
    ];

    const text = treeText(render(makeVnode()));

    expect(text).toContain("Awaiting permanent deletion");
  });

  it("toggles a file selection and shows the action bar", () => {
    StorageUsageList.results = [
      { id: FILE_A, name: "a.png", type: "file", size: 300 },
      { id: FILE_B, name: "b.txt", type: "file", size: 212 },
    ];

    const actionbarOf = (tree) => findAll(tree, (node) => node.tag === DashboardFsNodeActionbarView);

    // With no selection there is no action bar.
    expect(actionbarOf(render(makeVnode()))).toHaveLength(0);

    // Legend items are clickable too; only list entries take array children.
    const [firstEntry, secondEntry] = findAll(render(makeVnode()),
      (node) => node.tag === "li"
        && Array.isArray(node.children)
        && typeof node.attrs.onclick === "function");
    firstEntry.attrs.onclick(clickEvent);
    expect(StorageUsageList.selected.has(FILE_A)).toBe(true);

    // A plain click replaces the selection...
    secondEntry.attrs.onclick(clickEvent);
    expect(StorageUsageList.selected.size).toBe(1);
    expect(StorageUsageList.selected.has(FILE_B)).toBe(true);

    // ...whereas Ctrl adds to it.
    firstEntry.attrs.onclick({ ...clickEvent, ctrlKey: true });
    expect(StorageUsageList.selected.size).toBe(2);

    // Two selections switch to the action bar; invoke its real view so the
    // computed label is checked, not a serialized placeholder.
    const [actionbar] = actionbarOf(render(makeVnode()));
    expect(treeText(DashboardFsNodeActionbarView.view({ attrs: actionbar.attrs })))
      .toContain("Selected 2 items");
  });

  it("shows a load-more button only while a cursor remains", () => {
    StorageUsageList.nextCursor = null;
    expect(findAll(render(makeVnode()), (node) => node.tag === Button)).toHaveLength(0);

    StorageUsageList.nextCursor = "cursor1";
    const [button] = findAll(render(makeVnode()), (node) => node.tag === Button);
    const loadMore = vi.spyOn(StorageUsageList, "loadMore").mockResolvedValue({});

    button.attrs.onclick();

    expect(loadMore).toHaveBeenCalledTimes(1);
  });

  it("filters by a type segment and clears the filter on the second click", () => {
    StorageUsageList.byType = [
      { group: "images", label: "Images", bytes: 512, files: 1 },
      { group: "documents", label: "Documents", bytes: 300, files: 1 },
    ];
    const load = vi.spyOn(StorageUsageList, "load").mockResolvedValue({});

    // Interactive bar segments are real buttons with a pressed state.
    const segments = () => findAll(render(makeVnode()),
      (node) => node.tag === "button" && "aria-pressed" in node.attrs);

    expect(segments()).toHaveLength(2);
    expect(segments().every((segment) => segment.attrs["aria-pressed"] === "false")).toBe(true);

    const [imagesSegment] = segments();
    imagesSegment.attrs.onclick();

    expect(StorageUsageList.group).toBe("images");
    expect(load).toHaveBeenCalledTimes(1);

    // The active segment is pressed; clicking it again clears the filter.
    const [pressed] = segments().filter((segment) => segment.attrs["aria-pressed"] === "true");
    expect(pressed).toBeDefined();

    pressed.attrs.onclick();
    expect(StorageUsageList.group).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("shows the sort chip always and the filter chip only while filtered", () => {
    StorageUsageList.byType = [{ group: "images", label: "Images", bytes: 512, files: 1 }];

    const text = treeText(render(makeVnode()));
    expect(text).toContain("Sorted by size ↓");
    expect(text).not.toContain("Filtered by:");

    StorageUsageList.group = "images";

    const filtered = treeText(render(makeVnode()));
    expect(filtered).toContain("Filtered by: Images");

    // The filter button clears the filter and reloads.
    const clearButton = () => findAll(render(makeVnode()),
      (node) => node.attrs?.["aria-label"] === "Clear group filter");
    vi.spyOn(StorageUsageList, "load").mockResolvedValue({});
    clearButton()[0].attrs.onclick();

    expect(StorageUsageList.group).toBeNull();
    expect(clearButton()).toHaveLength(0);
  });

  it("shows loading and error states instead of the list", () => {
    StorageUsageList.results = [];

    StorageUsageList.isLoading = true;
    expect(treeText(render(makeVnode()))).toContain("Loading...");
    StorageUsageList.isLoading = false;

    StorageUsageList.error = { code: 500 };
    expect(treeText(render(makeVnode()))).toContain("Failed to load storage files.");
    StorageUsageList.error = null;
  });
});