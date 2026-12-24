import m from "mithril";
import {ensureAttribute} from "../utils/validation"
import {joinPath} from "../utils/urls";

/* Width reserved for the hidden-folders dropdown so it stays inside the
   viewport when the "…" control sits close to the right edge. */
const DOTS_MENU_WIDTH_PX = 208;
/* Gap between the "…" control and the dropdown that opens below it. */
const DOTS_MENU_OFFSET_PX = 4;
/* Dolphin-style indent per nesting level inside the hidden-folders dropdown. */
const DOTS_MENU_INDENT_REM = 0.75;
/* Indent stops growing past this level: beyond it the name area inside the
   dropdown gets squeezed faster than the hierarchy gets readable. */
const DOTS_MENU_MAX_INDENT_LEVELS = 8;
/* Safety margin subtracted from the available row width: offsetWidth rounds
   to whole pixels (deep paths accumulate a few px of optimism) and small
   metric drift would otherwise surface as a hairline overflow scrollbar. */
const CRUMB_FIT_RESERVE_PX = 16;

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
      title: name,
    }, isLast ? name : m(m.route.Link, linkAttrs, name))
  }
}

/* A long path never wraps: the row scrolls horizontally (see fsnode-list.scss)
   and the active (last) crumb is scrolled into view, so the current directory
   is not left outside the visible area. Explorer-style collapsing: as many
   trailing crumbs as fit stay visible, the ones that do not fit on the left
   go into the leading "…" control (below) whose dropdown lists them. The
   decision is made by measuring natural widths, not by a width threshold,
   so it works the same in every browser. */
export class BreadcrumbsView {
  constructor(vnode) {
    this.FsNodeList = ensureAttribute(vnode.attrs.FsNodeList);
    this.getPublicUrl = ensureAttribute(vnode.attrs.getPublicUrl);
    this.onDocumentClick = (event) => {
      if (event.target?.closest?.("[data-bc-dots], [data-bc-dots-menu]")) {
        return;
      }
      vnode.state.dotsMenu = null;
      m.redraw();
    };
  }

  oncreate(vnode) {
    this.vnode = vnode;
    document.addEventListener("click", this.onDocumentClick);
    /* Web fonts can land after the first measurement and change crumb
       widths; re-measure once they are ready. */
    document.fonts?.ready?.then(() => {
      if (this.olDom?.isConnected) {
        this.resyncOverflow();
      }
    });
    /* ResizeObserver is missing in some environments (jsdom). */
    if (typeof ResizeObserver !== "undefined" && vnode.dom?.firstElementChild) {
      this.resizeObserver = new ResizeObserver(() => this.resyncOverflow());
      this.resizeObserver.observe(vnode.dom.firstElementChild);
    }
  }

  onupdate(vnode) {
    this.vnode = vnode;
  }

  onremove() {
    document.removeEventListener("click", this.onDocumentClick);
    this.resizeObserver?.disconnect();
  }

  resyncOverflow() {
    const ol = this.olDom;
    if (!ol) {
      return;
    }
    /* Natural layout first: no crumb may feed the measurement that decides
       its own visibility, otherwise the state would oscillate. */
    const items = Array.from(ol.children);
    items.forEach((li) => li.classList.remove("bc-hide", "bc-nosep"));
    const dotsLi = items.find((li) => li.classList.contains("bc-dots")) ?? null;
    let dotsWidth = 0;
    if (dotsLi) {
      /* The control is hidden by CSS; reveal it inline just to measure it. */
      dotsLi.style.display = "list-item";
      dotsWidth = dotsLi.offsetWidth;
      dotsLi.style.display = "";
    }
    const crumbs = dotsLi ? items.slice(1) : items;
    const available = Math.max(0, ol.clientWidth - CRUMB_FIT_RESERVE_PX);
    const fits = (count, reserved) => {
      let width = reserved;
      for (let i = crumbs.length - count; i < crumbs.length; i += 1) {
        width += crumbs[i].offsetWidth;
      }
      return width <= available;
    };
    let visible = 0;
    while (visible < crumbs.length && fits(visible + 1, 0)) {
      visible += 1;
    }
    const showDots = Boolean(dotsLi) && visible < crumbs.length;
    if (showDots) {
      /* The dots reserve their own width: showing them can drop one more
         trailing crumb than measured without them. */
      let withDots = 0;
      while (withDots < crumbs.length && fits(withDots + 1, dotsWidth)) {
        withDots += 1;
      }
      /* The current folder stays visible even when it alone does not fit. */
      visible = Math.max(withDots, 1);
    }
    const hiddenCount = crumbs.length - visible;
    crumbs.forEach((li, index) => li.classList.toggle("bc-hide", index < hiddenCount));
    if (dotsLi) {
      dotsLi.classList.toggle("bc-dots-visible", showDots);
      /* Bootstrap derives the separator from the adjacent-sibling selector,
         which cannot see display:none items; while the dots are hidden they
         would still introduce one before the first crumb. */
      crumbs[0].classList.toggle("bc-nosep", !showDots);
    }
    this.hiddenCount = hiddenCount;
    /* Keep an open dropdown in sync with a resizing row. */
    if (this.vnode?.state?.dotsMenu) {
      m.redraw();
    }
    /* Optional calls: jsdom and other test environments lack scrollIntoView. */
    ol.lastElementChild?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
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

    const dotsMenu = vnode.state?.dotsMenu;
    const crumbLinks = pathArray.map((name, index, array) => (
      m(FsNodeBcLink, {
        name: index === 0 ? "Files" : name,
        index,
        array,
        getPublicUrl: this.getPublicUrl,
        onNavigate: vnode.attrs.onNavigate,
        node: nodes[index - 1],
      })
    ));

    /* First in the list: everything that does not fit from the left collapses
       into the control, the root crumb included. */
    if (pathArray.length > 1) {
      crumbLinks.unshift(m("li.breadcrumb-item.bc-dots[data-bc-dots]", [
        m("button.btn.btn-link.p-0.text-secondary", {
          type: "button",
          "aria-label": "Show hidden folders",
          "aria-expanded": String(Boolean(dotsMenu)),
          onclick: (event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            vnode.state.dotsMenu = dotsMenu ? null : {
              top: `${rect.bottom + DOTS_MENU_OFFSET_PX}px`,
              left: `${Math.min(rect.left, window.innerWidth - DOTS_MENU_WIDTH_PX)}px`,
            };
            m.redraw();
          },
        }, "…"),
      ]));
    }

    const hiddenCrumbs = pathArray.slice(0, this.hiddenCount ?? 0);
    return (
      m("nav.d-flex.align-items-center.gap-2.flex-grow-1.position-relative[aria-label=breadcrumb]",
        [
          m("ol.breadcrumb mb-0 flex-grow-1", {
            oncreate: (vn) => {
              this.olDom = vn.dom;
              this.resyncOverflow();
            },
            onupdate: (vn) => {
              this.olDom = vn.dom;
              this.resyncOverflow();
            },
          }, crumbLinks),
          /* Fixed to the viewport: the list scrolls horizontally and would
             otherwise clip an absolutely positioned menu. */
          dotsMenu && m("ul.dropdown-menu.show[data-bc-dots-menu]", {
            style: { position: "fixed", ...dotsMenu, maxWidth: "16rem" },
          }, hiddenCrumbs.map((name, index) => {
            const node = nodes[index - 1];
            const path = joinPath(...pathArray.slice(0, index + 1));
            /* The hidden crumbs form a prefix of the path, so their index is
               the nesting depth: each one sits a step right of the previous.
               The step travels as a CSS variable so a media query can drop it
               on small screens (fsnode-list.scss). */
            return m("li", m(m.route.Link, {
              class: "dropdown-item text-truncate",
              style: {
                "--bc-menu-indent": `${Math.min(index, DOTS_MENU_MAX_INDENT_LEVELS) * DOTS_MENU_INDENT_REM}rem`,
              },
              href: this.getPublicUrl(path),
              onclick: () => {
                vnode.state.dotsMenu = null;
                if (node?.id && vnode.attrs.onNavigate) {
                  vnode.attrs.onNavigate(node, path);
                }
              },
            }, index === 0 ? "Files" : name));
          })),
          ownerChip,
          sharedChip,
          readOnlyChip,
          vnode.attrs.actions,
        ]
      )
    )
  }
}
