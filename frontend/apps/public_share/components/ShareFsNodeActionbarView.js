import m from "mithril";

export const ShareFsNodeActionbarView = {
  view(vnode) {
    const { selectedList, onClose, onDownload } = vnode.attrs;
    const selectedItem = selectedList.length === 1 ? selectedList[0] : null;
    const canDownload = Boolean(selectedItem && selectedItem.download_url);
    const isDirectory = selectedItem?.type === "directory";

    const renderDownload = () => m("a.btn.btn-outline-light", {
      class: canDownload ? "" : "disabled",
      href: m.buildPathname(selectedItem?.download_url || "#", {
        disposition: "attachment",
      }),
      title: "Download",
      onclick: (event) => {
        if (!canDownload) {
          event.preventDefault();
          return;
        }
        if (isDirectory && onDownload) {
          event.preventDefault();
          onDownload(selectedItem);
        }
      },
    }, [
      m("span.fa.fa-download[aria-hidden=true]"),
      " ",
      // Two-button bar: labels fit from `lg` up, below it the buttons
      // are icon-only and the `title` carries the meaning.
      m("span.d-lg-inline-block.d-none", "Download"),
    ]);

    const renderActions = () => [
      renderDownload(),
      m("a.btn.btn-outline-light", {
        title: "Close",
        onclick: onClose,
      }, m("span.fa.fa-close[aria-hidden=true]")),
    ];

    return m(".row.app-ignore-selection.align-items-center.flex-grow-1", {
      // Flex item of the header body: without min-width: 0 the row keeps its
      // content width and overflows the card (same fix as the breadcrumb row).
      style: "min-width: 0;",
    }, [
      m(".col.text-truncate", { style: "min-width: 0;" }, m("span",
        { title: selectedItem?.name || null },
        selectedItem
          && m("span", [
            m("i.h5.mb-0.fa.d-none.d-lg-inline", {
              class: selectedItem.type === "directory" ? "fa-folder" : "fa-file",
            }),
            " ",
            selectedItem.name,
          ])
          || `Selected ${selectedList.length} items`,
      )),
      // Two sets from one renderer: spaced buttons from `md` up and, below it,
      // a compact Bootstrap button group (same pattern as the dashboard bar).
      // The column class feeds the mobile tap-target rules in fsnode-list.scss.
      m(".col.d-flex.justify-content-end.col-auto.fsnode-header__actions", [
        m(".d-none.d-md-flex.gap-2", renderActions()),
        m(".d-md-none.btn-group", renderActions()),
      ]),
    ]);
  },
};
