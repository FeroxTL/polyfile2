import { describe, expect, it, vi } from "vitest";
import m from "mithril";

import { DashboardFsNodeActionbarView } from "../DashboardFsNodeActionbarView";

const renderActionbar = (selectedList, handlers = {}) => (
  DashboardFsNodeActionbarView.view({
    attrs: {
      selectedList,
      onClose: vi.fn(),
      onShare: vi.fn(),
      onRemove: vi.fn(),
      onDownload: vi.fn(),
      ...handlers,
    },
  })
);

// The action column renders two sets from one renderer: spaced buttons
// (md and up) and a compact btn-group (below md). Both hold the same buttons:
// [download, share, more-menu, remove, close].
const getActionSets = (vnode) => vnode.children[1].children;
const getActions = (vnode) => getActionSets(vnode)[0].children;
const getMobileActions = (vnode) => getActionSets(vnode)[1].children;
const getDownloadLink = (vnode) => getActions(vnode)[0];
// Rename / Move / Copy to moved into the "more" dropdown: the menu vnode sits
// at index 2 and carries its items as plain attrs.
const getMoreItems = (vnode) => getActions(vnode)[2].attrs.items;

describe("DashboardFsNodeActionbarView", () => {
  it("truncates the selected name and exposes it as a tooltip", () => {
    const name = "a-very-long-file-name.txt";
    const [selectionCell] = renderActionbar([
      { name, type: "file", download_url: "/download/file/" },
    ]).children;

    // The column must both truncate and be allowed to shrink below the
    // name's width, otherwise the actions get pushed off-screen.
    expect(selectionCell.attrs.className).toContain("text-truncate");
    expect(selectionCell.attrs.style).toContain("min-width: 0");
    expect(selectionCell.children[0].attrs.title).toBe(name);
  });

  it("renders spaced buttons at md and up and a button group below", () => {
    const vnode = renderActionbar([
      { name: "file.txt", type: "file", download_url: "/download/file/" },
    ]);
    const [spacedSet, groupSet] = getActionSets(vnode);

    // The old per-button `me-md-2` margins collapsed below md and the rounded
    // buttons collided; the two sets replace them with spacing and a group.
    expect(spacedSet.attrs.className).toContain("d-none");
    expect(spacedSet.attrs.className).toContain("d-md-flex");
    expect(spacedSet.attrs.className).toContain("gap-2");
    expect(groupSet.attrs.className).toContain("d-md-none");
    expect(groupSet.attrs.className).toContain("btn-group");

    // Same buttons in both sets, no leftover margins, and the column class
    // feeds the mobile tap-target styles (fsnode-list.scss).
    expect(getActions(vnode)).toHaveLength(5);
    expect(getMobileActions(vnode)).toHaveLength(5);
    expect(getActions(vnode)[0].attrs.className).not.toContain("me-md-2");
    expect(vnode.children[1].attrs.className).toContain("fsnode-header__actions");
  });

  it("disables download without a selected item", () => {
    const downloadLink = getDownloadLink(renderActionbar([]));

    expect(downloadLink.attrs.className).toContain("disabled");
  });

  it("links files directly to their download URL", () => {
    const selectedItem = {
      name: "file.txt",
      type: "file",
      download_url: "/download/file/",
    };
    const onDownload = vi.fn();
    const downloadLink = getDownloadLink(renderActionbar(
      [selectedItem],
      { onDownload },
    ));
    const event = { preventDefault: vi.fn() };

    downloadLink.attrs.onclick(event);

    expect(downloadLink.attrs.href).toBe(m.buildPathname(
      selectedItem.download_url,
      { disposition: "attachment" },
    ));
    expect(onDownload).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("opens the archive modal for directories", () => {
    const selectedItem = {
      name: "docs",
      type: "directory",
      download_url: "/download/node/",
    };
    const onDownload = vi.fn();
    const downloadLink = getDownloadLink(renderActionbar(
      [selectedItem],
      { onDownload },
    ));
    const event = { preventDefault: vi.fn() };

    downloadLink.attrs.onclick(event);

    expect(onDownload).toHaveBeenCalledWith(selectedItem);
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it("opens the share modal for the selected item", () => {
    const selectedItem = {
      name: "file.txt",
      type: "file",
      download_url: "/download/file/",
    };
    const onShare = vi.fn();
    const [, shareLink] = getActions(renderActionbar([selectedItem], { onShare }));

    shareLink.attrs.onclick({ preventDefault: vi.fn() });

    expect(onShare).toHaveBeenCalledWith(selectedItem);
  });

  it("disables sharing for a shared folder link (alias)", () => {
    const selectedItem = {
      name: "S",
      type: "symlink",
      download_url: "/download/alias/",
    };
    const onShare = vi.fn();
    const [, shareLink] = getActions(renderActionbar([selectedItem], { onShare }));

    expect(shareLink.attrs.className).toContain("disabled");
  });

  it("opens the archive modal for a shared folder link", () => {
    const selectedItem = {
      name: "S",
      type: "symlink",
      download_url: "/download/alias/",
    };
    const onDownload = vi.fn();
    const downloadLink = getDownloadLink(renderActionbar(
      [selectedItem],
      { onDownload },
    ));
    const event = { preventDefault: vi.fn() };

    downloadLink.attrs.onclick(event);

    expect(downloadLink.attrs.className).not.toContain("disabled");
    expect(onDownload).toHaveBeenCalledWith(selectedItem);
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it("opens the rename modal for the selected item", () => {
    const selectedItem = {
      name: "file.txt",
      type: "file",
      download_url: "/download/file/",
    };
    const onRename = vi.fn();
    const [renameItem] = getMoreItems(renderActionbar([selectedItem], { onRename }));

    expect(renameItem.disabled).not.toBe(true);

    renameItem.onClick();

    expect(onRename).toHaveBeenCalledWith(selectedItem);
  });

  it("disables rename when several items are selected", () => {
    const [renameItem] = getMoreItems(renderActionbar([
      { name: "a.txt", type: "file", download_url: "/download/a/" },
      { name: "b.txt", type: "file", download_url: "/download/b/" },
    ]));

    expect(renameItem.disabled).toBe(true);
  });

  it("opens the move modal for the selected item", () => {
    const selectedItem = {
      name: "file.txt",
      type: "file",
      download_url: "/download/file/",
    };
    const onMove = vi.fn();
    const [, moveItem] = getMoreItems(renderActionbar([selectedItem], { onMove }));

    expect(moveItem.disabled).not.toBe(true);

    moveItem.onClick();

    expect(onMove).toHaveBeenCalledWith([selectedItem]);
  });

  it("enables move and passes the whole selection", () => {
    const items = [
      { name: "a.txt", type: "file", download_url: "/download/a/" },
      { name: "b.txt", type: "file", download_url: "/download/b/" },
    ];
    const onMove = vi.fn();
    const [, moveItem] = getMoreItems(renderActionbar(items, { onMove }));

    expect(moveItem.disabled).not.toBe(true);

    moveItem.onClick();

    expect(onMove).toHaveBeenCalledWith(items);
  });

  it("hands the whole selection to the copy dialog", () => {
    const selectedItem = {
      name: "file.txt",
      type: "file",
      download_url: "/download/file/",
    };
    const onCopy = vi.fn();
    const [, , copyItem] = getMoreItems(renderActionbar(
      [selectedItem],
      { onCopy },
    ));

    expect(copyItem.title).toBe("Copy to");
    expect(copyItem.disabled).not.toBe(true);
    copyItem.onClick();
    expect(onCopy).toHaveBeenCalledWith([selectedItem]);
  });

  it("hands a multi-selection to the copy dialog in one go", () => {
    const selected = [
      { name: "a.txt", type: "file", download_url: "/download/a/" },
      { name: "b.txt", type: "file", download_url: "/download/b/" },
    ];
    const onCopy = vi.fn();
    const [, , copyItem] = getMoreItems(renderActionbar(selected, { onCopy }));

    expect(copyItem.disabled).not.toBe(true);
    copyItem.onClick();
    expect(onCopy).toHaveBeenCalledWith(selected);
  });

  it("disables the copy action without a selection", () => {
    const [, , copyItem] = getMoreItems(renderActionbar([]));

    expect(copyItem.disabled).toBe(true);
  });

  it("clears the selection from the close button", () => {
    const onClose = vi.fn();
    const actions = getActions(renderActionbar([
      { name: "file.txt", type: "file", download_url: "/download/file/" },
    ], { onClose }));

    actions[4].attrs.onclick();

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("opens the remove modal", () => {
    const onRemove = vi.fn();
    const actions = getActions(renderActionbar([
      { name: "file.txt", type: "file", download_url: "/download/file/" },
    ], { onRemove }));

    actions[3].attrs.onclick({});

    expect(onRemove).toHaveBeenCalledWith(false);
  });

  it("pre-checks the permanent delete on Shift+click", () => {
    const onRemove = vi.fn();
    const actions = getActions(renderActionbar([
      { name: "file.txt", type: "file", download_url: "/download/file/" },
    ], { onRemove }));

    actions[3].attrs.onclick({ shiftKey: true });

    expect(onRemove).toHaveBeenCalledWith(true);
  });
});

describe("DashboardFsNodeActionbarView read-only folder", () => {
  const SELECTED = { name: "file.txt", type: "file", download_url: "/download/file/" };
  const renderReadOnly = (handlers = {}) => renderActionbar([SELECTED], { canWrite: false, ...handlers });
  const getMutating = (vnode) => {
    const actions = getActions(vnode);
    // [download, share, more-menu, remove, close]; rename/move/copy are menu items.
    const [rename, move, copy] = getMoreItems(vnode);
    return { share: actions[1], rename, move, copy, remove: actions[3] };
  };

  it("disables rename, move and remove without blocking copy", () => {
    const onRename = vi.fn();
    const onMove = vi.fn();
    const onCopy = vi.fn();
    const onRemove = vi.fn();
    const { rename, move, copy, remove } = getMutating(renderReadOnly({
      onRename, onMove, onCopy, onRemove,
    }));

    // Menu items are gated by the `disabled` flag; the anchor by the class.
    expect(rename.disabled).toBe(true);
    expect(move.disabled).toBe(true);
    expect(remove.attrs.className).toContain("disabled");
    expect(copy.disabled).not.toBe(true);

    // The disabled anchor has no handler: clicking it is a no-op.
    expect(remove.attrs.onclick).toBeNull();

    copy.onClick();
    expect(onCopy).toHaveBeenCalledWith([SELECTED]);
  });

  it("disables sharing for a non-owner inside a shared folder", () => {
    const onShare = vi.fn();
    const { share } = getMutating(renderReadOnly({ shareAllowed: false, onShare }));

    expect(share.attrs.className).toContain("disabled");
    expect(share.attrs.onclick).toBeNull();
  });

  it("keeps share enabled for the owner of the folder", () => {
    const onShare = vi.fn();
    const { share } = getMutating(renderActionbar([SELECTED], { onShare }));

    expect(share.attrs.className).not.toContain("disabled");
    share.attrs.onclick({ preventDefault: vi.fn() });
    expect(onShare).toHaveBeenCalledWith(SELECTED);
  });

  it("keeps every action enabled when no access payload has loaded yet", () => {
    const { rename, move, remove, share } = getMutating(renderActionbar([SELECTED]));

    expect(rename.disabled).not.toBe(true);
    expect(move.disabled).not.toBe(true);
    expect(remove.attrs.className).not.toContain("disabled");
    expect(share.attrs.className).not.toContain("disabled");
  });
});
