import { describe, expect, it, vi } from "vitest";
import m from "mithril";

import { ShareFsNodeActionbarView } from "../ShareFsNodeActionbarView";

const renderActionbar = (
  selectedList,
  onClose = vi.fn(),
  onDownload = vi.fn(),
) => (
  ShareFsNodeActionbarView.view({
    attrs: {
      selectedList,
      onClose,
      onDownload,
    },
  })
);

// The action column renders two sets from one renderer: spaced buttons
// (md and up) and a compact btn-group (below md), each [download, close].
const getSet = (vnode, index) => vnode.children[1].children[index].children;
const getDownloadLink = (vnode) => getSet(vnode, 0)[0];
const getCloseLink = (vnode) => getSet(vnode, 0)[1];

describe("ShareFsNodeActionbarView", () => {
  it("truncates the selected name and exposes it as a tooltip", () => {
    const name = "a-very-long-folder-name";
    const [selectionCell] = renderActionbar([
      { name, type: "directory", download_url: "/api/shares/download/token/node/" },
    ]).children;

    expect(selectionCell.attrs.className).toContain("text-truncate");
    expect(selectionCell.children[0].attrs.title).toBe(name);
  });

  it("renders spaced buttons at md and up and a button group below", () => {
    const vnode = renderActionbar([
      { name: "file.txt", type: "file", download_url: "/s/download/token/file/" },
    ]);
    const [spacedSet, groupSet] = vnode.children[1].children;

    // The old `me-md-2` margin collapsed below md; the two sets replace it
    // with spacing (md and up) and a compact Bootstrap group (below md).
    expect(spacedSet.attrs.className).toContain("d-none");
    expect(spacedSet.attrs.className).toContain("d-md-flex");
    expect(spacedSet.attrs.className).toContain("gap-2");
    expect(groupSet.attrs.className).toContain("d-md-none");
    expect(groupSet.attrs.className).toContain("btn-group");

    // Both sets mirror each other, and the column class feeds the mobile
    // tap-target styles (fsnode-list.scss).
    expect(getSet(vnode, 0)).toHaveLength(2);
    expect(getSet(vnode, 1)).toHaveLength(2);
    expect(vnode.children[1].attrs.className).toContain("fsnode-header__actions");
  });

  it("enables download when the selected item has a download URL", () => {
    const selectedItem = {
      name: "file.txt",
      type: "file",
      download_url: "/api/shares/download/token/file/",
    };
    const downloadLink = getDownloadLink(renderActionbar([selectedItem]));

    expect(downloadLink.attrs.className).not.toContain("disabled");
    expect(downloadLink.attrs.href).toBe(m.buildPathname(selectedItem.download_url, {
      disposition: "attachment",
    }));
  });

  it("disables download when the selected item has no download URL", () => {
    const selectedItem = {
      name: "docs",
      type: "directory",
      download_url: "",
    };
    const downloadLink = getDownloadLink(renderActionbar([selectedItem]));

    expect(downloadLink.attrs.className).toContain("disabled");
  });

  it("hands directory downloads to the archive handler", () => {
    const selectedItem = {
      name: "docs",
      type: "directory",
      download_url: "/s/download/token/node/",
    };
    const onDownload = vi.fn();
    const downloadLink = getDownloadLink(renderActionbar(
      [selectedItem],
      vi.fn(),
      onDownload,
    ));
    const event = { preventDefault: vi.fn() };

    downloadLink.attrs.onclick(event);

    expect(onDownload).toHaveBeenCalledWith(selectedItem);
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it("lets file downloads navigate normally", () => {
    const selectedItem = {
      name: "file.txt",
      type: "file",
      download_url: "/s/download/token/file/",
    };
    const onDownload = vi.fn();
    const downloadLink = getDownloadLink(renderActionbar(
      [selectedItem],
      vi.fn(),
      onDownload,
    ));
    const event = { preventDefault: vi.fn() };

    downloadLink.attrs.onclick(event);

    expect(onDownload).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("hides the Download label below sm and keeps the default button size", () => {
    const downloadLink = getDownloadLink(renderActionbar([
      { name: "file.txt", type: "file", download_url: "/s/download/token/file/" },
    ]));

    // Unstyled with the dashboard bar: no btn-sm on the link...
    expect(downloadLink.attrs.className ?? "").not.toContain("btn-sm");

    // ...and the label collapses to an icon below `sm`, where the `title`
    // carries the meaning.
    const label = downloadLink.children.find(
      (child) => child.tag === "span" && child.children?.[0]?.tag === "#",
    );
    expect(label.attrs.className).toBe("d-lg-inline-block d-none");
  });

  it("clears the selection when the close button is clicked", () => {
    const onClose = vi.fn();
    const closeLink = getCloseLink(renderActionbar([
      {
        name: "file.txt",
        type: "file",
        download_url: "/api/shares/download/token/file/",
      },
    ], onClose));

    closeLink.attrs.onclick();

    expect(onClose).toHaveBeenCalledOnce();
  });
});
