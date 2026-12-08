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

const getActions = (vnode) => vnode.children[1].children;
const getDownloadLink = (vnode) => getActions(vnode)[0];

describe("DashboardFsNodeActionbarView", () => {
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
    const [, , renameLink] = getActions(renderActionbar([selectedItem], { onRename }));

    expect(renameLink.attrs.className).not.toContain("disabled");

    renameLink.attrs.onclick({ preventDefault: vi.fn() });

    expect(onRename).toHaveBeenCalledWith(selectedItem);
  });

  it("disables rename when several items are selected", () => {
    const [, , renameLink] = getActions(renderActionbar([
      { name: "a.txt", type: "file", download_url: "/download/a/" },
      { name: "b.txt", type: "file", download_url: "/download/b/" },
    ]));

    expect(renameLink.attrs.className).toContain("disabled");
  });

  it("opens the move modal for the selected item", () => {
    const selectedItem = {
      name: "file.txt",
      type: "file",
      download_url: "/download/file/",
    };
    const onMove = vi.fn();
    const [, , , moveLink] = getActions(renderActionbar([selectedItem], { onMove }));

    expect(moveLink.attrs.className).not.toContain("disabled");

    moveLink.attrs.onclick({ preventDefault: vi.fn() });

    expect(onMove).toHaveBeenCalledWith([selectedItem]);
  });

  it("enables move and passes the whole selection", () => {
    const items = [
      { name: "a.txt", type: "file", download_url: "/download/a/" },
      { name: "b.txt", type: "file", download_url: "/download/b/" },
    ];
    const onMove = vi.fn();
    const [, , , moveLink] = getActions(renderActionbar(items, { onMove }));

    expect(moveLink.attrs.className).not.toContain("disabled");

    moveLink.attrs.onclick({ preventDefault: vi.fn() });

    expect(onMove).toHaveBeenCalledWith(items);
  });

  it("hands the whole selection to the copy dialog", () => {
    const selectedItem = {
      name: "file.txt",
      type: "file",
      download_url: "/download/file/",
    };
    const onCopy = vi.fn();
    const [, , , , copyLink] = getActions(renderActionbar(
      [selectedItem],
      { onCopy },
    ));

    expect(copyLink.attrs.title).toBe("Copy to");
    expect(copyLink.attrs.className).not.toContain("disabled");
    copyLink.attrs.onclick({ preventDefault: vi.fn() });
    expect(onCopy).toHaveBeenCalledWith([selectedItem]);
  });

  it("hands a multi-selection to the copy dialog in one go", () => {
    const selected = [
      { name: "a.txt", type: "file", download_url: "/download/a/" },
      { name: "b.txt", type: "file", download_url: "/download/b/" },
    ];
    const onCopy = vi.fn();
    const [, , , , copyLink] = getActions(renderActionbar(selected, { onCopy }));

    expect(copyLink.attrs.className).not.toContain("disabled");
    copyLink.attrs.onclick({ preventDefault: vi.fn() });
    expect(onCopy).toHaveBeenCalledWith(selected);
  });

  it("disables the copy action without a selection", () => {
    const [, , , , copyLink] = getActions(renderActionbar([]));

    expect(copyLink.attrs.className).toContain("disabled");
  });

  it("clears the selection from the close button", () => {
    const onClose = vi.fn();
    const actions = getActions(renderActionbar([
      { name: "file.txt", type: "file", download_url: "/download/file/" },
    ], { onClose }));

    actions[6].attrs.onclick();

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("opens the remove modal", () => {
    const onRemove = vi.fn();
    const actions = getActions(renderActionbar([
      { name: "file.txt", type: "file", download_url: "/download/file/" },
    ], { onRemove }));

    actions[5].attrs.onclick();

    expect(onRemove).toHaveBeenCalledOnce();
  });
});

describe("DashboardFsNodeActionbarView read-only folder", () => {
  const SELECTED = { name: "file.txt", type: "file", download_url: "/download/file/" };
  const renderReadOnly = (handlers = {}) => renderActionbar([SELECTED], { canWrite: false, ...handlers });
  const getMutating = (vnode) => {
    const actions = getActions(vnode);
    // [download, share, rename, move, copy, remove]
    return { share: actions[1], rename: actions[2], move: actions[3], copy: actions[4], remove: actions[5] };
  };

  it("disables rename, move and remove without blocking copy", () => {
    const onRename = vi.fn();
    const onMove = vi.fn();
    const onCopy = vi.fn();
    const onRemove = vi.fn();
    const { rename, move, copy, remove } = getMutating(renderReadOnly({
      onRename, onMove, onCopy, onRemove,
    }));

    expect(rename.attrs.className).toContain("disabled");
    expect(move.attrs.className).toContain("disabled");
    expect(remove.attrs.className).toContain("disabled");
    expect(copy.attrs.className).not.toContain("disabled");

    // Disabled actions have no handler: clicking them is a no-op.
    expect(rename.attrs.onclick).toBeNull();
    expect(move.attrs.onclick).toBeNull();
    expect(remove.attrs.onclick).toBeNull();

    copy.attrs.onclick({ preventDefault: vi.fn() });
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

    expect(rename.attrs.className).not.toContain("disabled");
    expect(move.attrs.className).not.toContain("disabled");
    expect(remove.attrs.className).not.toContain("disabled");
    expect(share.attrs.className).not.toContain("disabled");
  });
});
