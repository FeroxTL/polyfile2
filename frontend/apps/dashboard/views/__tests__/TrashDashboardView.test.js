import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../components/DashboardShell", () => ({
  DashboardShell: {
    view: (vnode) => vnode.children,
  },
}));
vi.mock("../../modals/TrashConfirmModal", () => ({
  showTrashConfirmModal: vi.fn(),
}));
vi.mock("../../modals/RestoreMonitorModal", () => ({
  showRestoreMonitorModal: vi.fn(),
}));
vi.mock("@polyfile/core/ui-kit/button", () => ({
  // A function component: m() accepts it without invoking the view,
  // so the vnode keeps its attrs/children for the tests to inspect.
  default: () => ({ tag: "button" }),
}));

import m from "mithril";
import Button from "@polyfile/core/ui-kit/button";
import { FsNodeErrorView } from "@polyfile/core/components/FsNodeErrorView";
import { showTrashConfirmModal } from "../../modals/TrashConfirmModal";
import { showRestoreMonitorModal } from "../../modals/RestoreMonitorModal";
import { TrashList } from "../../services/TrashList";
import {
  TrashDashboardListView,
  TrashDashboardView,
  TrashEmptyListView,
  TrashFsNodeItemView,
} from "../TrashDashboardView";

const ENTRY_A = {
  id: "11111111-1111-1111-1111-111111111111", name: "a.txt", type: "file", trashed_at: "2026-01-01T00:00:00Z"
};
const ENTRY_B = {
  id: "22222222-2222-2222-2222-222222222222", name: "docs", type: "directory", trashed_at: "2026-01-02T00:00:00Z"
};

/** Render the page view and return the resulting vnode tree. */
const render = (vnode) => TrashDashboardView.view(vnode);

/** Render the unified list view wired the way the page wires it. */
const renderList = () => {
  const attrs = { fsnodeList: TrashList, navigationHandler: null, showSortControl: false };
  const listView = new TrashDashboardListView({ attrs });
  return listView.view({ attrs });
};

/** Render one entry's row the way the list renders it. */
const renderRow = (fsNode) => TrashFsNodeItemView.view({
  attrs: { fsnodeList: TrashList, fsNode, navigationHandler: null },
});

/** Create the unified list view instance the page wires. */
const createListView = () => new TrashDashboardListView({
  attrs: { fsnodeList: TrashList, navigationHandler: null, showSortControl: false },
});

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

const findButtons = (tree) => findAll(tree, (node) => node.tag === Button);

/** The clickable list item inside a rendered row. */
const rowItem = (fsNode) => findAll(renderRow(fsNode),
  (node) => node.tag === "li" && typeof node.attrs.onclick === "function")[0];

/** Fake event for entry click handlers that call preventDefault/stopPropagation. */
const entryClick = (flags = {}) => ({
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
  ...flags,
});

beforeEach(() => {
  TrashList.elements = [];
  TrashList.error = null;
  TrashList.xhr = null;
  TrashList.cursorId = null;
  TrashList.selectionAnchorId = null;
  TrashList.cursorFocusPending = false;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(showTrashConfirmModal).mockClear();
  vi.mocked(showRestoreMonitorModal).mockClear();
});

describe("TrashDashboardView", () => {
  it("loads the trash on init", () => {
    const load = vi.spyOn(TrashList, "load").mockResolvedValue({});
    TrashDashboardView.oninit({ state: {} });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("renders the unified list view in a fixed contents mode", () => {
    const listViews = findAll(render({ state: { service: TrashList } }),
      (node) => node.tag === TrashDashboardListView);
    expect(listViews).toHaveLength(1);
    expect(listViews[0].attrs.fsnodeList).toBe(TrashList);
    expect(listViews[0].attrs.showSortControl).toBe(false);
    expect(listViews[0].attrs.viewMode).toBeUndefined();
  });

  it("shows 'Empty trash' when entries exist and nothing is selected", () => {
    TrashList.elements = [ENTRY_A];
    const buttons = findButtons(render({ state: { service: TrashList } }));
    expect(buttons).toHaveLength(1);
  });

  it("truncates a long entry name in the selection bar", () => {
    const longName = "x".repeat(300);
    const entry = { ...ENTRY_A, name: longName };
    TrashList.elements = [entry];
    rowItem(entry).attrs.onclick(entryClick());

    const tree = render({ state: { service: TrashList } });
    // Mithril wraps string children in {tag: "#"} vnodes.
    const [nameSpan] = findAll(tree,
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
    // A copy: selectFsNode mutates the entry, and ENTRY_A is shared.
    TrashList.elements = [{ ...ENTRY_A }];
    TrashList.selectFsNode(TrashList.elements[0]);
    const buttons = findButtons(render({ state: { service: TrashList } }));

    // Unstyled with the dashboard bar: no btn-sm anywhere...
    for (const button of buttons) {
      expect(button.attrs.className ?? "").not.toContain("btn-sm");
    }

    // ...and the text labels collapse to icons below `sm`, where the
    // `title` attributes carry the meaning.
    const restoreLabel = buttons[0].children.find(
      (child) => child.tag === "span" && child.children?.[0]?.tag === "#",
    );
    expect(restoreLabel.attrs.className).toBe("d-none d-lg-inline");

    // The button group must not shrink: squeezed buttons wrap their labels
    // and grow taller when the selected name is long.
    const tree = render({ state: { service: TrashList } });
    const [group] = findAll(tree,
      (node) => node.tag === "div" && node.attrs?.className?.includes("gap-2"));
    expect(group.attrs.className).toContain("flex-shrink-0");
  });

  it("hides 'Empty trash' when every entry belongs to a foreign tree", () => {
    TrashList.elements = [{ ...ENTRY_A, is_shared: true, can_purge: false }];
    expect(findButtons(render({ state: { service: TrashList } }))).toHaveLength(0);
  });

  it("disables permanent deletion for entries the user can not purge", () => {
    TrashList.elements = [{ ...ENTRY_A, is_shared: true, can_purge: false }];
    TrashList.selectFsNode(TrashList.elements[0]);
    const buttons = findButtons(render({ state: { service: TrashList } }));
    const deletePermanently = buttons.find((button) => (
      JSON.stringify(button.children).includes("Delete permanently")
    ));

    expect(deletePermanently.attrs.disabled).toBe(true);
  });

  it("shows restore/delete actions when entries are selected", () => {
    TrashList.elements = [ENTRY_A, ENTRY_B];
    TrashList.selectFsNode(TrashList.elements[0]);
    const buttons = findButtons(render({ state: { service: TrashList } }));
    // Restore, Delete permanently and clear-selection.
    expect(buttons).toHaveLength(3);
  });

  it("opens the restore monitor for the selection", () => {
    TrashList.elements = [ENTRY_A, ENTRY_B];
    TrashList.selectFsNode(TrashList.elements[0]);
    TrashList.selectFsNode(TrashList.elements[1], { additive: true });
    const vnode = { state: { service: TrashList } };
    const [restoreButton] = findButtons(render(vnode));
    restoreButton.attrs.onclick();

    expect(showRestoreMonitorModal).toHaveBeenCalledTimes(1);
    const [[attrs]] = showRestoreMonitorModal.mock.calls;
    expect(attrs.entries).toEqual([ENTRY_A, ENTRY_B]);
    expect(attrs.service).toBe(TrashList);
  });

  it("opens the permanent delete confirm for the selection", () => {
    TrashList.elements = [ENTRY_A];
    TrashList.selectFsNode(TrashList.elements[0]);
    const [, deletePermanently] = findButtons(render({ state: { service: TrashList } }));
    deletePermanently.attrs.onclick();

    expect(showTrashConfirmModal).toHaveBeenCalledTimes(1);
    const [[attrs]] = showTrashConfirmModal.mock.calls;
    expect(attrs.entries).toEqual([ENTRY_A]);
  });
});

describe("TrashDashboardListView", () => {
  it("renders the empty state without the 'Empty trash' action", () => {
    // The empty state is a component vnode; invoke its view to check the text.
    expect(JSON.stringify(TrashEmptyListView.view())).toContain("Trash is empty.");
    // The list itself renders no rows for an empty trash.
    const [list] = findAll(renderList(), (node) => node.tag === "ul");
    expect(list.children).toEqual([]);
  });

  it("renders one row per entry", () => {
    TrashList.elements = [ENTRY_A, ENTRY_B];
    const rows = findAll(renderList(), (node) => node.tag === TrashFsNodeItemView);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.attrs.fsNode)).toEqual([ENTRY_A, ENTRY_B]);
  });

  it("marks entries trashed inside shared folders", () => {
    const tree = JSON.stringify(TrashFsNodeItemView.view({
      attrs: {
        fsnodeList: TrashList,
        fsNode: { ...ENTRY_A, is_shared: true, owner: "Alice", trashed_by: "Bob", can_purge: false },
      },
    }));

    expect(tree).toContain("Shared");
    expect(tree).toContain("deleted by Bob");
  });

  it("selects entries with the Files-page click contract", () => {
    TrashList.elements = [ENTRY_A, ENTRY_B];

    // A plain click selects the entry.
    rowItem(ENTRY_A).attrs.onclick(entryClick());
    expect(TrashList.elements[0].selected).toBe(true);

    // Ctrl/Cmd adds to the selection instead of replacing it.
    rowItem(ENTRY_B).attrs.onclick(entryClick({ ctrlKey: true }));
    expect(TrashList.getSelected()).toHaveLength(2);

    // A plain click replaces the selection again.
    rowItem(ENTRY_A).attrs.onclick(entryClick());
    expect(TrashList.getSelected()).toEqual([TrashList.elements[0]]);
  });

  it("selects a range on a shift click", () => {
    TrashList.elements = [ENTRY_A, ENTRY_B];

    rowItem(ENTRY_A).attrs.onclick(entryClick());
    rowItem(ENTRY_B).attrs.onclick(entryClick({ shiftKey: true }));

    expect(TrashList.getSelected()).toHaveLength(2);
  });

  it("shows the loading and error states", () => {
    TrashList.xhr = {};
    expect(treeText(renderList())).toContain("Loading..");
    TrashList.xhr = null;

    TrashList.error = new Error("boom");
    const tree = renderList();
    expect(findAll(tree, (node) => node.tag === FsNodeErrorView)).toHaveLength(1);
  });

  it("clears the selection on a document click outside marked areas", () => {
    vi.spyOn(m, "redraw").mockReturnValue(null);
    TrashList.elements = [ENTRY_A];
    TrashList.selectFsNode(TrashList.elements[0]);

    const listView = createListView();
    listView.onDocumentClick({ target: { closest: () => null } });

    expect(TrashList.getSelected()).toEqual([]);
  });

  it("keeps the selection when the click happens inside an ignored area", () => {
    vi.spyOn(m, "redraw").mockReturnValue(null);
    TrashList.elements = [ENTRY_A];
    TrashList.selectFsNode(TrashList.elements[0]);

    const listView = createListView();
    listView.onDocumentClick({
      target: { closest: (selector) => (selector === ".app-ignore-selection" ? {} : null) },
    });

    expect(TrashList.elements[0].selected).toBe(true);
  });
});
