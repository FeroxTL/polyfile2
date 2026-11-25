import m from "mithril";

import { getFsNodeIconClass } from "@polyfile/core/utils/fileIcons";
import { FavoriteList } from "../services/FavoriteList";
import { navigateToFsNode } from "../utils/navigateToFsNode";

const STORAGE_KEY = "polyfile:favorites:collapsed";

const readCollapsed = () => {
  try {
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
};

const writeCollapsed = (collapsed) => {
  try {
    localStorage.setItem(STORAGE_KEY, collapsed ? "1" : "0");
  } catch {
    // The browser may disable localStorage in private mode or tests.
  }
};

const renderStatus = () => {
  const baseAttrs = { key: "favorites-status" };

  if (FavoriteList.error) {
    return m("li.nav-item", baseAttrs, [
      m("span.small.text-danger.px-2", "Could not load favorites "),
      m("button.btn.btn-link.btn-sm.p-0.small[type=button]", {
        onclick: () => {
          FavoriteList.load().catch(() => null);
        },
      }, "Retry"),
    ]);
  }

  if (!FavoriteList.isLoaded) {
    return m("li.nav-item.text-secondary.small.px-2", baseAttrs, "Loading…");
  }

  if (FavoriteList.items.length === 0) {
    return m("li.nav-item.text-secondary.small.px-2", baseAttrs, "No favorites yet");
  }

  // When the list is populated every child has a key, so the fragment must not
  // contain a null hole. An empty keyed fragment keeps the children uniform.
  return m.fragment({ key: "favorites-status" }, []);
};

const renderFavorite = (favorite) => m(
  "li.nav-item.w-100",
  { key: favorite.id, style: { minWidth: "0" } },
  m(".d-flex.align-items-center", { style: { minWidth: "0" } }, [
    m("a.nav-link.flex-grow-1.d-flex.align-items-center", {
      href: "#",
      title: favorite.fs_node.name,
      style: { minWidth: "0" },
      onclick: (event) => {
        event.preventDefault();
        navigateToFsNode(favorite.fs_node);
      },
    }, [
      m("i.fa.me-2", {
        class: getFsNodeIconClass(favorite.fs_node),
        "aria-hidden": "true",
      }),
      m("span.text-truncate", {
        style: { minWidth: "0", flex: "1 1 auto" },
      }, favorite.fs_node.name),
    ]),

    m("button.btn.btn-link.btn-sm.p-0.text-secondary[type=button]", {
      title: "Remove from favorites",
      "aria-label": "Remove from favorites",
      onclick: (event) => {
        event.preventDefault();
        event.stopPropagation();
        FavoriteList.toggle(favorite.fs_node);
      },
    }, m("i.fa.fa-xmark[aria-hidden=true]")),
  ]),
);

/**
 * Collapsible favourites section for the dashboard sidebar.
 *
 * The section is loaded once and kept in sync by the service. The collapsed
 * state is a UI preference and lives in localStorage.
 */
export const FavoriteSection = {
  oninit(vnode) {
    vnode.state.collapsed = readCollapsed();
    if (!FavoriteList.isLoaded) {
      FavoriteList.load().catch(() => null);
    }
  },

  view(vnode) {
    const { collapsed } = vnode.state;
    const status = renderStatus();

    return m("li.nav-item.w-100", { style: { minWidth: "0" } }, [
      m("button.nav-link.w-100.text-start.d-flex.align-items-center[type=button]", {
        "aria-expanded": String(!collapsed),
        "aria-controls": "favorites-list",
        onclick: () => {
          vnode.state.collapsed = !vnode.state.collapsed;
          writeCollapsed(vnode.state.collapsed);
        },
      }, [
        m("i.fa.fa-star.me-2[aria-hidden=true]"),
        m("span.flex-grow-1", "Favorites"),
        FavoriteList.items.length > 0
          && m("span.badge.text-bg-secondary.ms-2.me-2", FavoriteList.items.length),
        m("i.fa", {
          class: collapsed ? "fa-chevron-down" : "fa-chevron-up",
          "aria-hidden": "true",
        }),
      ]),

      !collapsed && m("ul.nav.flex-column.ms-3#favorites-list", [
        status,
        ...FavoriteList.items.map(renderFavorite),
      ]),
    ]);
  },
};
