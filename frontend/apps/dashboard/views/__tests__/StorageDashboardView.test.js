import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

vi.mock("../../components/DashboardShell", () => ({
  DashboardShell: {
    view: (vnode) => vnode.children,
  },
}));
vi.mock("../../modals/TrashConfirmModal", () => ({
  showTrashConfirmModal: vi.fn(),
}));

import { DashboardFsNodeActionbarView } from "../../components/DashboardFsNodeActionbarView";
import { FsNodeErrorView } from "@polyfile/core/components/FsNodeErrorView";
import Button from "@polyfile/core/ui-kit/button";
import { showTrashConfirmModal } from "../../modals/TrashConfirmModal";
import { Quota } from "../../services/Quota";
import { StorageUsageList } from "../../services/StorageUsageList";
import {
  StorageDashboardListView,
  StorageDashboardView,
  StorageFsNodeItemView,
} from "../StorageDashboardView";

const FILE_A = "11111111-1111-1111-1111-111111111111";
const FILE_B = "22222222-2222-2222-2222-222222222222";

/** Render the page view and return the resulting vnode tree. */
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

/** Fake event for row click handlers that call preventDefault/stopPropagation. */
const clickEvent = { preventDefault: vi.fn(), stopPropagation: vi.fn() };

/** Render the unified list view wired the way the page wires it. */
const renderList = () => {
  const attrs = { fsnodeList: StorageUsageList, navigationHandler: null, showSortControl: false };
  const listView = new StorageDashboardListView({ attrs });
  return listView.view({ attrs });
};

beforeEach(() => {
  // The view renders the shared singleton service, so every test starts from
  // a clean slate.
  Quota.reset();
  StorageUsageList.elements = [];
  StorageUsageList.error = null;
  StorageUsageList.xhr = null;
  StorageUsageList.cursorId = null;
  StorageUsageList.selectionAnchorId = null;
  StorageUsageList.cursorFocusPending = false;
  StorageUsageList.group = null;
  StorageUsageList.totals = { bytes: 0, files: 0 };
  StorageUsageList.byType = [];
  StorageUsageList.byState = [];
  StorageUsageList.nextCursor = null;
  StorageUsageList.isLoadingMore = false;
  StorageUsageList.loadMoreError = null;
  vi.restoreAllMocks();
});

afterEach(() => {
  Quota.reset();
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

    const text = treeText(render(makeVnode()));

    expect(text).toContain("Storage management");
    expect(text).toContain("Storage is not limited.");
  });

  it("renders a quota line when the bytes limit is known", () => {
    Quota.data = { enabled: true, limits: [{ key: "bytes", used: 1024, limit: 4096 }] };

    const text = treeText(render(makeVnode()));

    expect(text).toContain("Storage management");
    // Unlimited wording only shows when there is no bytes entry.
    expect(text).not.toContain("Storage is not limited.");
  });

  it("renders the two breakdown bars and one list item per file", () => {
    StorageUsageList.elements = [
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

    // Only the non-empty type segment is rendered as an interactive bar.
    const segments = findAll(render(makeVnode()),
      (node) => node.tag === "button" && "aria-pressed" in node.attrs);
    expect(segments).toHaveLength(1);
    expect(segments[0].attrs.title).toContain("Images");
  });

  it("badges pending and trashed files", () => {
    const rowText = (fsNode) => JSON.stringify(StorageFsNodeItemView.view({
      attrs: { fsnodeList: StorageUsageList, fsNode, navigationHandler: null },
    }));

    expect(rowText({ id: FILE_B, name: "b.txt", type: "file", size: 20, state: "pending_purge" }))
      .toContain("Awaiting permanent deletion");
    expect(rowText({ id: FILE_B, name: "b.txt", type: "file", size: 20, state: "trash" }))
      .toContain("In Trash");
  });

  it("toggles a file selection and shows the action bar", () => {
    StorageUsageList.elements = [
      { id: FILE_A, name: "a.png", type: "file", size: 300, state: "active" },
      { id: FILE_B, name: "b.txt", type: "file", size: 212, state: "active" },
    ];

    const actionbarOf = (tree) => findAll(tree, (node) => node.tag === DashboardFsNodeActionbarView);
    const renderRow = (fsNode) => StorageFsNodeItemView.view({
      attrs: { fsnodeList: StorageUsageList, fsNode, navigationHandler: null },
    });
    const rowItem = (fsNode) => findAll(renderRow(fsNode),
      (node) => node.tag === "li" && typeof node.attrs.onclick === "function")[0];

    // With no selection there is no action bar.
    expect(actionbarOf(render(makeVnode()))).toHaveLength(0);

    // A plain click selects the row.
    rowItem(StorageUsageList.elements[0]).attrs.onclick(clickEvent);
    expect(StorageUsageList.getSelected().map((item) => item.id)).toEqual([FILE_A]);

    // A plain click replaces the selection...
    rowItem(StorageUsageList.elements[1]).attrs.onclick(clickEvent);
    expect(StorageUsageList.getSelected().map((item) => item.id)).toEqual([FILE_B]);

    // ...whereas Ctrl adds to it.
    rowItem(StorageUsageList.elements[0]).attrs.onclick({ ...clickEvent, ctrlKey: true });
    expect(StorageUsageList.getSelected()).toHaveLength(2);

    // Two selections switch to the action bar; invoke its real view so the
    // computed label is checked, not a serialized placeholder.
    const [actionbar] = actionbarOf(render(makeVnode()));
    expect(treeText(DashboardFsNodeActionbarView.view({ attrs: actionbar.attrs })))
      .toContain("Selected 2 items");
  });

  it("replaces the action bar with a simplified one for non-active rows", () => {
    StorageUsageList.elements = [
      { id: FILE_A, name: "a.png", type: "file", size: 300, state: "active", can_purge: true },
      { id: FILE_B, name: "b.txt", type: "file", size: 212, state: "trash", can_purge: true },
    ];
    const renderRow = (fsNode) => StorageFsNodeItemView.view({
      attrs: { fsnodeList: StorageUsageList, fsNode, navigationHandler: null },
    });
    const rowItem = (fsNode) => findAll(renderRow(fsNode),
      (node) => node.tag === "li" && typeof node.attrs.onclick === "function")[0];

    // A mixed selection (any non-active row) drops the full bar, which would
    // offer rename/move/copy/download that the backend rejects for them.
    rowItem(StorageUsageList.elements[1]).attrs.onclick(clickEvent);
    const tree = render(makeVnode());
    expect(findAll(tree, (node) => node.tag === DashboardFsNodeActionbarView)).toHaveLength(0);
    expect(treeText(tree)).toContain("Delete permanently");
    expect(treeText(tree)).toContain("Selected: b.txt");

    // A pure active selection keeps the full bar.
    rowItem(StorageUsageList.elements[0]).attrs.onclick(clickEvent);
    expect(findAll(render(makeVnode()),
      (node) => node.tag === DashboardFsNodeActionbarView)).toHaveLength(1);
  });

  it("truncates a long name in the simplified selection bar", () => {
    const longName = "x".repeat(300);
    const entry = { id: FILE_B, name: longName, type: "file", size: 212, state: "trash", can_purge: true };
    StorageUsageList.elements = [entry];
    const [rowItem] = findAll(StorageFsNodeItemView.view({
      attrs: { fsnodeList: StorageUsageList, fsNode: entry, navigationHandler: null },
    }), (node) => node.tag === "li" && typeof node.attrs.onclick === "function");
    rowItem.attrs.onclick(clickEvent);

    // Mithril wraps string children in {tag: "#"} vnodes.
    const [nameSpan] = findAll(render(makeVnode()),
      (node) => node.tag === "span"
        && node.children?.[0]?.tag === "#"
        && node.children[0].children === `Selected: ${longName}`);

    // The name column must shrink and clip with an ellipsis instead of
    // wrapping the bar over two lines.
    expect(nameSpan.attrs.className).toContain("text-truncate");
    expect(nameSpan.attrs.style).toContain("min-width: 0");
    expect(nameSpan.attrs.title).toBe(longName);
  });

  it("uses default-size buttons with labels hidden below sm", () => {
    const entry = { id: FILE_B, name: "b.txt", type: "file", size: 212, state: "trash", can_purge: true };
    StorageUsageList.elements = [entry];
    const [rowItem] = findAll(StorageFsNodeItemView.view({
      attrs: { fsnodeList: StorageUsageList, fsNode: entry, navigationHandler: null },
    }), (node) => node.tag === "li" && typeof node.attrs.onclick === "function");
    rowItem.attrs.onclick(clickEvent);

    const buttons = findAll(render(makeVnode()), (node) => node.tag === Button);
    expect(buttons.length).toBeGreaterThan(0);

    // Unstyled with the dashboard bar: no btn-sm anywhere...
    for (const button of buttons) {
      expect(button.attrs.className ?? "").not.toContain("btn-sm");
    }

    // ...and the text label collapses to an icon below `sm`.
    const [deleteButton] = buttons;
    const label = deleteButton.children.find(
      (child) => child.tag === "span" && child.children?.[0]?.tag === "#",
    );
    expect(label.attrs.className).toBe("d-none d-lg-inline");

    // The button group must not shrink: squeezed buttons wrap their labels
    // and grow taller when the selected name is long.
    const tree = render(makeVnode());
    const [group] = findAll(tree,
      (node) => node.tag === "div" && node.attrs?.className?.includes("gap-2"));
    expect(group.attrs.className).toContain("flex-shrink-0");
  });

  it("disables Delete permanently when no selected row can be purged", () => {
    StorageUsageList.elements = [
      { id: FILE_A, name: "a.png", type: "file", size: 300, state: "active", can_purge: true },
      { id: FILE_B, name: "b.txt", type: "file", size: 212, state: "pending_purge", can_purge: false },
    ];
    const renderRow = (fsNode) => StorageFsNodeItemView.view({
      attrs: { fsnodeList: StorageUsageList, fsNode, navigationHandler: null },
    });
    const rowItem = (fsNode) => findAll(renderRow(fsNode),
      (node) => node.tag === "li" && typeof node.attrs.onclick === "function")[0];

    rowItem(StorageUsageList.elements[1]).attrs.onclick(clickEvent);

    const [deleteButton] = findAll(render(makeVnode()), (node) => (
      node.tag === Button && JSON.stringify(node.children).includes("Delete permanently")
    ));
    expect(deleteButton.attrs.disabled).toBe(true);
  });

  it("deletes the selection permanently through the confirm modal", async () => {
    showTrashConfirmModal.mockClear();
    StorageUsageList.elements = [
      { id: FILE_B, name: "b.txt", type: "file", size: 212, state: "trash", can_purge: true },
    ];
    const renderRow = (fsNode) => StorageFsNodeItemView.view({
      attrs: { fsnodeList: StorageUsageList, fsNode, navigationHandler: null },
    });
    const rowItem = (fsNode) => findAll(renderRow(fsNode),
      (node) => node.tag === "li" && typeof node.attrs.onclick === "function")[0];
    rowItem(StorageUsageList.elements[0]).attrs.onclick(clickEvent);

    const [deleteButton] = findAll(render(makeVnode()), (node) => (
      node.tag === Button && JSON.stringify(node.children).includes("Delete permanently")
    ));
    const deletePermanent = vi.spyOn(StorageUsageList, "deletePermanent").mockResolvedValue({});
    const reload = vi.spyOn(StorageUsageList, "reload").mockResolvedValue({});

    deleteButton.attrs.onclick();

    // The modal confirms before anything is sent; the storage rows are not
    // trash entries on this page, so the message must not say "from the Trash".
    const [[confirmAttrs]] = showTrashConfirmModal.mock.calls;
    expect(deletePermanent).not.toHaveBeenCalled();
    expect(confirmAttrs.message).toContain("b.txt");
    expect(confirmAttrs.message).not.toContain("Trash");

    await confirmAttrs.onConfirm(confirmAttrs.entries);

    expect(deletePermanent).toHaveBeenCalledWith(StorageUsageList.elements[0]);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("clears the selection with the simplified bar's close button", () => {
    StorageUsageList.elements = [
      { id: FILE_B, name: "b.txt", type: "file", size: 212, state: "trash", can_purge: true },
    ];
    const renderRow = (fsNode) => StorageFsNodeItemView.view({
      attrs: { fsnodeList: StorageUsageList, fsNode, navigationHandler: null },
    });
    const rowItem = (fsNode) => findAll(renderRow(fsNode),
      (node) => node.tag === "li" && typeof node.attrs.onclick === "function")[0];
    rowItem(StorageUsageList.elements[0]).attrs.onclick(clickEvent);
    expect(StorageUsageList.getSelected()).toHaveLength(1);

    const [closeButton] = findAll(render(makeVnode()), (node) => (
      node.tag === Button && node.attrs.title === "Clear selection"
    ));
    closeButton.attrs.onclick();

    expect(StorageUsageList.getSelected()).toHaveLength(0);
  });

  it("shows a load-more button only while a cursor remains", () => {
    // The button click schedules a redraw, which needs a DOM in the node env.
    vi.spyOn(m, "redraw").mockImplementation(() => null);

    const loadMoreButtons = (tree) => findAll(tree, (node) => (
      node.tag === "button" && JSON.stringify(node.children).includes("Load more")
    ));

    StorageUsageList.nextCursor = null;
    expect(loadMoreButtons(renderList())).toHaveLength(0);

    StorageUsageList.nextCursor = "cursor1";
    const [button] = loadMoreButtons(renderList());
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

  it("shows the loading state instead of the list", () => {
    // A live XHR keeps the base list in the loading state.
    StorageUsageList.xhr = {};
    expect(treeText(renderList())).toContain("Loading..");
    StorageUsageList.xhr = null;
  });

  it("shows the error view with a retry handler", () => {
    StorageUsageList.error = { code: 500 };
    const load = vi.spyOn(StorageUsageList, "load").mockResolvedValue({});

    // The error branch lives inside the list view, wired by the page.
    const attrs = {
      fsnodeList: StorageUsageList,
      navigationHandler: null,
      showSortControl: false,
      onRetry: () => StorageUsageList.load(),
    };
    const tree = new StorageDashboardListView({ attrs }).view({ attrs });
    const errorViews = findAll(tree, (node) => node.tag === FsNodeErrorView);

    expect(errorViews).toHaveLength(1);
    expect(errorViews[0].attrs.onRetry).toBeTypeOf("function");
    errorViews[0].attrs.onRetry();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("renders the unified list view without a sort control", () => {
    const listViews = findAll(render(makeVnode()),
      (node) => node.tag === StorageDashboardListView);
    expect(listViews).toHaveLength(1);
    expect(listViews[0].attrs.fsnodeList).toBe(StorageUsageList);
    expect(listViews[0].attrs.showSortControl).toBe(false);
    expect(listViews[0].attrs.viewMode).toBeUndefined();
  });
});