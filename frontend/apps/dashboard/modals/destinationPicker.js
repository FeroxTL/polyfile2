import m from "mithril";

import { AUTO_LOAD_MAX_ELEMENTS } from "@polyfile/core/services/FsNodeList";
import Button from "@polyfile/core/ui-kit/button";
import { getFsNodeIconClass } from "@polyfile/core/utils/fileIcons";
import { API_V1_FSNODE, API_V1_FSNODE_BY_ID } from "../constants/endpoints";

/**
 * Shared machinery of the "Move to" and "Copy to" destination pickers.
 *
 * The modals own their submit logic and the vnode state shape
 * (`fsNodeList`, `loading`, `error`); everything below only renders and
 * loads the directory tree. `renderDirectories` takes an optional
 * `isRowDisabled(directory)` callback returning `null` or a reason string;
 * a disabled row keeps the reason as its title.
 */

/**
 * Directory rows shown by the picker.
 *
 * Shared folder links (symlinks) are directories too: the backend resolves
 * the destination and enforces the editor role.
 *
 * @param {FsNodeList} list - Loaded picker list.
 * @returns {Array} Directory nodes only.
 */
export const getDirectories = (list) => (
  list.elements.filter((node) => node.type === "directory" || node.type === "symlink")
);

/**
 * Breadcrumb items for the picker location.
 *
 * The virtual root is always the first item and is active while no real
 * directory is loaded. The active item is derived from the node id rather
 * than from its position, so a node repeated in `ancestors` stays active
 * instead of turning into a link to itself.
 *
 * @param {FsNodeList} fsNodeList - Listing whose `current` and `ancestors`
 *   describe the directory displayed by the picker.
 * @returns {Array<{id: string|null, name: string, active?: boolean}>} Items.
 */
export const getBreadcrumbItems = (fsNodeList) => {
  const { current } = fsNodeList;
  const ancestors = fsNodeList.ancestors || [];
  const currentId = current?.id ?? null;
  const items = [{ id: null, name: "Files", active: currentId === null }];

  ancestors.forEach((ancestor) => {
    items.push({
      id: ancestor.id,
      name: ancestor.name,
      active: currentId !== null && ancestor.id === currentId,
    });
  });

  const currentListed = ancestors.some((ancestor) => ancestor.id === currentId);
  if (currentId !== null && !currentListed) {
    items.push({
      id: currentId,
      name: current.name,
      active: true,
    });
  }

  return items;
};

/**
 * Destination id selected in the picker.
 *
 * @param {Object} vnode - Modal vnode.
 * @returns {string|null} Directory UUID, or `null` for the virtual root.
 */
export const getTargetId = (vnode) => vnode.state.fsNodeList.current?.id ?? null;

/**
 * Load the virtual root or a directory into the picker list.
 *
 * @param {Object} vnode - Modal vnode.
 * @param {string|null} nodeId - Directory UUID; `null` loads the virtual root.
 * @returns {Promise<void>}
 */
export const loadDirectory = (vnode, nodeId) => {
  const { fsNodeList } = vnode.state;
  vnode.state.error = null;
  vnode.state.loading = true;

  const request = nodeId
    ? fsNodeList.load(m.buildPathname(API_V1_FSNODE_BY_ID, { id: nodeId }), {})
    : fsNodeList.load(API_V1_FSNODE, { path: "/" });

  return request.then(() => {
    vnode.state.loading = false;
    vnode.state.error = fsNodeList.error;
  }, (error) => {
    vnode.state.loading = false;
    vnode.state.error = error;
  });
};

/**
 * Whether the picker may pull another page automatically.
 *
 * @param {FsNodeList} fsNodeList - Picker listing.
 * @returns {boolean} True when auto-loading may issue a request.
 */
export const canAutoLoadDirectories = (fsNodeList) => Boolean(
  fsNodeList.hasMore
  && !fsNodeList.isLoadingMore
  && !fsNodeList.loadMoreError
  && fsNodeList.elements.length < AUTO_LOAD_MAX_ELEMENTS,
);

/**
 * Load the next page of directories, if any.
 *
 * @param {Object} vnode - Modal vnode.
 * @returns {Promise<void>}
 */
export const loadMoreDirectories = (vnode) => {
  const { fsNodeList } = vnode.state;
  if (!fsNodeList.hasMore || fsNodeList.isLoadingMore || !fsNodeList.loadMore) {
    return Promise.resolve();
  }
  const request = fsNodeList.loadMore();
  m.redraw();
  return request.then(() => m.redraw());
};

/**
 * Keep loading pages while the sentinel stays on screen, up to the cap.
 *
 * @param {Object} vnode - Modal vnode.
 * @returns {void}
 */
export const autoLoadDirectories = (vnode) => {
  const { fsNodeList } = vnode.state;
  if (!vnode.state.loadMoreVisible || !canAutoLoadDirectories(fsNodeList)) {
    return;
  }
  const previousLength = fsNodeList.elements.length;
  loadMoreDirectories(vnode).then(() => {
    if (
      vnode.state.loadMoreVisible
      && fsNodeList.elements.length > previousLength
      && canAutoLoadDirectories(fsNodeList)
    ) {
      autoLoadDirectories(vnode);
    }
  });
};

/**
 * Attach the sentinel that pulls the next page of directories.
 *
 * @param {Object} vnode - Modal vnode.
 * @param {Element} element - Sentinel DOM node inside `.modal-body`.
 * @returns {void}
 */
export const observeLoadMore = (vnode, element) => {
  if (typeof IntersectionObserver === "undefined") {
    return;
  }
  if (!vnode.state.loadMoreObserver) {
    vnode.state.loadMoreObserver = new IntersectionObserver((entries) => {
      vnode.state.loadMoreVisible = entries.some((entry) => entry.isIntersecting);
      if (vnode.state.loadMoreVisible) {
        autoLoadDirectories(vnode);
      }
    }, { rootMargin: "200px" });
  }
  vnode.state.loadMoreObserver.observe(element);
};

/**
 * Detach the load-more sentinel.
 *
 * @param {Object} vnode - Modal vnode.
 * @param {Element} element - Sentinel DOM node.
 * @returns {void}
 */
export const unobserveLoadMore = (vnode, element) => {
  if (vnode.state.loadMoreObserver) {
    vnode.state.loadMoreObserver.unobserve(element);
    vnode.state.loadMoreVisible = false;
  }
};

/**
 * Footer of the directory list: auto-load sentinel or the manual button.
 *
 * @param {Object} vnode - Modal vnode.
 * @returns {Array|Object|null} Mithril children.
 */
export const renderLoadMore = (vnode) => {
  const { fsNodeList } = vnode.state;
  if (!fsNodeList.hasMore) {
    return null;
  }

  const manualOnly = fsNodeList.elements.length >= AUTO_LOAD_MAX_ELEMENTS;
  const showButton = manualOnly
    || Boolean(fsNodeList.loadMoreError)
    || typeof IntersectionObserver === "undefined";

  const children = [];
  if (fsNodeList.isLoadingMore) {
    children.push(m(".text-muted.my-2", "Loading…"));
  }
  if (showButton) {
    // TODO: show `fsNodeList.loadMoreError` via Toasts once they are implemented.
    children.push(m("div.text-center.my-2", m(Button, {
      type: "button",
      class: "btn-outline-secondary btn-sm",
      disabled: fsNodeList.isLoadingMore,
      onclick: () => loadMoreDirectories(vnode),
    }, "Load more")));
  } else {
    children.push(m("div.text-center.my-2", {
      oncreate: (sentinelVnode) => observeLoadMore(vnode, sentinelVnode.dom),
      onremove: (sentinelVnode) => unobserveLoadMore(vnode, sentinelVnode.dom),
    }, m("span.visually-hidden", "Loading more")));
  }
  return children;
};

export const renderBreadcrumbs = (vnode) => {
  const items = getBreadcrumbItems(vnode.state.fsNodeList);

  return m(
    "nav[aria-label=breadcrumb]",
    m("ol.breadcrumb.mb-0", items.map((item) => m(
      "li.breadcrumb-item",
      { class: item.active ? "active" : null, title: item.name },
      item.active
        ? item.name
        : m("a", {
          href: "#",
          onclick: (event) => {
            event.preventDefault();
            loadDirectory(vnode, item.id);
          },
        }, item.name),
    ))),
  );
};

/**
 * Whether a destination folder accepts writes.
 *
 * Every listing row carries a server-resolved ``access`` payload, so a
 * folder reached through a symlink answers like any other: an editor grant
 * is writable, a view-only grant is not. A row without the payload (older
 * payloads) stays assumed writable, as before.
 *
 * @param {Object} directory - API row of ``type === "directory"``.
 * @returns {boolean} ``true`` unless the server says read-only.
 */
export const canWriteDirectory = (directory) =>
  directory?.access?.can_write !== false;

/**
 * Directory rows of the picker.
 *
 * `isRowDisabled(directory)` returns `null` for an enterable row or a
 * reason string for a disabled one; a disabled row shows the reason as its
 * title instead of opening the directory.
 *
 * @param {Object} vnode - Modal vnode.
 * @param {Object} [options] - Row customization.
 * @param {Function} [options.isRowDisabled] - `null` or a reason string.
 * @returns {Object} Mithril children.
 */
export const renderDirectories = (vnode, { isRowDisabled = () => null } = {}) => {
  const { fsNodeList } = vnode.state;
  const directories = getDirectories(fsNodeList);

  if (directories.length === 0) {
    return m(".text-muted", "No subdirectories");
  }

  return m(".list-group.list-group-flush", directories.map((directory) => {
    const disabledReason = isRowDisabled(directory);

    return m(
      "button.list-group-item.list-group-item-action.d-flex.align-items-center.gap-2",
      {
        type: "button",
        disabled: disabledReason !== null,
        title: disabledReason ?? directory.name,
        onclick: () => {
          if (disabledReason === null) {
            loadDirectory(vnode, directory.id);
          }
        },
      },
      [
        m("span.fa[aria-hidden=true]", { class: getFsNodeIconClass(directory) }),
        m("span.flex-grow-1.text-start", directory.name),
        directory.type === "symlink" && m("span.fa.fa-lock.text-muted[aria-hidden=true]", {
          title: directory.access?.can_write === false
            ? "This folder is read-only"
            : null,
        }),
        m("span.fa.fa-chevron-right[aria-hidden=true]"),
      ],
    );
  }));
};
