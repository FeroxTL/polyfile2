import m from "mithril";
import {ensureAttribute} from "../utils/validation"
import {joinPath} from "../utils/urls";

const FsNodeBcLink = {
  view(vnode) {
    const
      {name, index, array, getPublicUrl, onNavigate, node} = vnode.attrs,
      isLast = vnode.attrs.index === array.length - 1;
    const path = joinPath(...array.slice(0, index + 1));
    const linkAttrs = { href: getPublicUrl(path) };

    if (node?.id && onNavigate) {
      /* Preload the target by UUID; m.route.Link still performs the
      path-based navigation and keeps modifier clicks working. */
      linkAttrs.onclick = () => onNavigate(node, path);
    }

    return m("li.breadcrumb-item", {
      class: isLast ? "active" : null,
    }, isLast ? name : m(m.route.Link, linkAttrs, name))
  }
}

export class BreadcrumbsView {
  constructor(vnode) {
    this.FsNodeList = ensureAttribute(vnode.attrs.FsNodeList);
    this.getPublicUrl = ensureAttribute(vnode.attrs.getPublicUrl);
  }

  view(vnode) {
    if (this.FsNodeList.current === null) {
      return null
    }

    const pathArray = ["", ...this.FsNodeList.pathSegments];
    const { breadcrumbNodes: nodes = [] } = this.FsNodeList;
    const { current } = this.FsNodeList;
    const access = current.access || {};
    const ownerChip = current.owner && (access.is_shared || access.is_link)
      ? m("span.small.text-muted.text-nowrap", [
        m("i.fa.fa-user.me-1[aria-hidden=true]"),
        current.owner,
      ])
      : null;
    const sharedChip = current.shared_with_count > 0
      ? m("span.badge.text-bg-secondary.text-nowrap", {
        title: `Shared with ${current.shared_with_count} user(s)`,
      }, [
        m("i.fa.fa-user-group.me-1[aria-hidden=true]"),
        String(current.shared_with_count),
      ])
      : null;
    // Server-computed write access: the chip appears only when the answer is
    // an explicit "no", so listings without an access payload stay untouched.
    const readOnlyChip = access.can_write === false
      ? m("span.small.text-muted.text-nowrap", {
        title: "This folder is read-only",
      }, [
        m("i.fa.fa-lock[aria-hidden=true]"),
      ])
      : null;

    return (
      m("div.card",
        m("nav.card-body[aria-label=breadcrumb].d-flex.align-items-center.gap-2",
          [
            m("ol.breadcrumb mb-0 flex-grow-1", pathArray.map((name, index, array) => (
              m(FsNodeBcLink, {
                name: index === 0 ? "Files" : name,
                index,
                array,
                getPublicUrl: this.getPublicUrl,
                onNavigate: vnode.attrs.onNavigate,
                node: nodes[index - 1],
              })
            ))),
            ownerChip,
            sharedChip,
            readOnlyChip,
            vnode.attrs.actions,
          ]
        )
      )
    )
  }
}
