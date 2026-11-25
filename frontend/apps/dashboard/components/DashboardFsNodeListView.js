import m from "mithril";
import {FsNodeListView} from "@polyfile/core/components/FsNodeListView";
import {FsNodeEmptyDirectoryView} from "./FsNodeEmptyDirectoryView";
import {FavoriteList} from "../services/FavoriteList";

const renderFavoriteAction = (fsNode) => {
  const isFavorite = FavoriteList.has(fsNode.id);

  return m("button.btn.btn-link.p-0.ms-2.text-reset[type=button]", {
    title: isFavorite ? "Remove from favorites" : "Add to favorites",
    "aria-label": isFavorite ? "Remove from favorites" : "Add to favorites",
    "aria-pressed": isFavorite ? "true" : "false",
    onclick: (event) => {
      event.preventDefault();
      event.stopPropagation();
      FavoriteList.toggle(fsNode);
    },
  }, m("i.fa", {
    class: isFavorite ? "fa-star" : "fa-regular fa-star",
    "aria-hidden": "true",
  }));
};

const renderShareAction = (onShareClick, fsNode) => {
  if (!fsNode.share || !onShareClick) {
    return null;
  }

  return m("button.btn btn-link p-0 ms-2 text-reset", {
    type: "button",
    title: "Open share link",
    "aria-label": "Open share link",
    onclick: (e) => {
      e.preventDefault();
      e.stopPropagation();
      onShareClick(fsNode);
    },
  }, m("i.fa fa-link[aria-hidden=true]"));
};

export class DashboardFsNodeListView extends FsNodeListView {
  EmptyListView = FsNodeEmptyDirectoryView

  childViewAttrs(vnode, item) {
    return {
      ...super.childViewAttrs(vnode, item),
      renderLeadingActions: (fsNode) => renderFavoriteAction(fsNode),
      renderActions: (fsNode) => renderShareAction(vnode.attrs.onShareClick, fsNode),
    };
  }
}
