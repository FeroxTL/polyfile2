import m from "mithril";
import { getFsNodeIconClass } from "@polyfile/core/utils/fileIcons";
import { navigateToFsNode } from "../../utils/navigateToFsNode";

/**
 * Single search result row.
 *
 * Clicking a result loads the node by UUID and navigates the dashboard to it,
 * matching the public shares behaviour.
 */
export const SearchResultItem = {
  view(vnode) {
    const { fsNode } = vnode.attrs;
    const iconClass = getFsNodeIconClass(fsNode);

    const activate = () => {
      navigateToFsNode(fsNode);
    };

    return m("li.list-group-item.list-group-item-action.list-group-item-light.py-3", {
      role: "button",
      tabindex: "0",
      onclick: activate,
      onkeydown: (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activate();
        }
      },
    }, [
      m(".row.align-items-center.g-2", [
        m(".col-auto", m("span.fsnode-icon", m("i.h4.mb-0.fa", { class: iconClass }))),
        m(".col.text-truncate", fsNode.name),
        m(".col-auto.ms-auto.text-end.text-truncate.text-muted.d-none.d-md-block", fsNode.parent?.name || ""),
        m(".col-auto.text-muted.text-capitalize.d-none.d-sm-block", fsNode.type),
      ]),
    ]);
  },
};
