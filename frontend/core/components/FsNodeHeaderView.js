import m from "mithril";
import { ensureAttribute } from "../utils/validation";
import { BreadcrumbsView } from "./BreadcrumbsView";

/**
 * Header card shared by FsNode listings.
 *
 * Shows breadcrumbs by default and the caller's selection action bar when
 * `actionbar` is provided. Keeping one card and one card body for both states
 * gives them the same height, so selecting a node does not shift the list.
 */
export const FsNodeHeaderView = {
  view(vnode) {
    const {
      FsNodeList,
      getPublicUrl,
      onNavigate,
      actions,
      actionbar,
    } = vnode.attrs;
    ensureAttribute(FsNodeList);
    ensureAttribute(getPublicUrl);
    const hasActionbar = Boolean(actionbar);

    return m(".card.fsnode-header", {
      class: hasActionbar ? "text-bg-dark sticky-top" : null,
    }, m(".card-body.fsnode-header__body.p-2.ps-3", hasActionbar
      ? actionbar
      : m(BreadcrumbsView, {
        FsNodeList,
        getPublicUrl,
        onNavigate,
        actions,
      })));
  },
};
