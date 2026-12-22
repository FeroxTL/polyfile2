import m from "mithril";
import { FsNodeItemView } from "./FsNodeItemView";
import {FsNodeErrorView} from "./FsNodeErrorView";
import {FsNodeSortControl} from "./FsNodeSortControl";
import {validateAttributes} from "@polyfile/core/utils/validation";
import {AUTO_LOAD_MAX_ELEMENTS} from "@polyfile/core/services/FsNodeList";

/**
 * Mithril component displayed when a directory contains no child nodes.
 */
export const FsNodeListEmptyView = {
  view() {
    return m("span", "This directory is empty")
  }
}


/**
 * Mithril component that displays a list of filesystem nodes.
 * 
 * This component handles the rendering of file and directory structures, providing a list view that supports:
 * - Breadcrumbs and Action Bars (optional)
 * - Loading and Error states
 * - Empty state display
 * - Selection via document click events
 * - Server-side sorting and infinite scroll over paginated listings
 *
 * @param {Object} vnode - The Mithril virtual node.
 * @param {Object} vnode.attrs - Attributes for the component.
 * @param {Object} vnode.attrs.fsnodeList - The object representing the filesystem node list,
 *                                            containing elements, loading state, and error information.
 * @param {Function} [vnode.attrs.navigationHandler] - A handler for navigation events.
 * @param {Function} [vnode.attrs.breadcrumbs] - A component to render breadcrumbs.
 * @param {Function} [vnode.attrs.actionBar] - A component to render an action bar.
 */
export class FsNodeListView {
  FsNodeChildView = FsNodeItemView
  EmptyListView = FsNodeListEmptyView

  constructor(vnode) {
    validateAttributes(
      vnode.attrs,
      ["fsnodeList", "navigationHandler"],
    );
    this.fsnodeList = vnode.attrs.fsnodeList;
    this.onDocumentClick = this.onDocumentClick.bind(this);
    this.observer = null;
    this.sentinel = null;
    this.sentinelVisible = false;
  }

  onDocumentClick(e) {
    if ((!e.target.closest(".app-ignore-selection")) && this.fsnodeList) {
      this.fsnodeList.selectFsNode();
      m.redraw();
    }
  }

  oncreate() {
    document.addEventListener("click", this.onDocumentClick);
  }

  onremove() {
    document.removeEventListener("click", this.onDocumentClick);
    if (this.observer !== null) {
      this.observer.disconnect();
      this.observer = null;
    }
  }

  childViewAttrs(vnode, item) {
    return {
      fsNode: item,
      fsnodeList: this.fsnodeList,
      navigationHandler: vnode.attrs.navigationHandler,
    };
  }

  /**
   * Whether automatic loading of the next page is allowed right now.
   *
   * @returns {boolean} True when auto-loading may issue a request.
   */
  canAutoLoad() {
    const list = this.fsnodeList;
    return Boolean(
      list.loadMore
      && list.hasMore
      && !list.is_loading
      && !list.isLoadingMore
      && !list.loadMoreError
      && list.elements.length < AUTO_LOAD_MAX_ELEMENTS,
    );
  }

  /**
   * Load pages while the sentinel stays on screen, up to the auto-load cap.
   *
   * @returns {void}
   */
  loadNextPage() {
    if (!this.canAutoLoad()) {
      return;
    }

    const previousLength = this.fsnodeList.elements.length;
    const request = this.fsnodeList.loadMore();
    // Reflect the loading indicator immediately, not only after the response.
    m.redraw();
    request.then(() => {
      m.redraw();
      if (this.sentinelVisible && this.fsnodeList.elements.length > previousLength) {
        this.loadNextPage();
      }
    });
  }

  observeSentinel(element) {
    this.sentinel = element;
    if (typeof IntersectionObserver === "undefined") {
      return;
    }
    if (this.observer === null) {
      this.observer = new IntersectionObserver((entries) => {
        this.sentinelVisible = entries.some((entry) => entry.isIntersecting);
        if (this.sentinelVisible) {
          this.loadNextPage();
        }
      }, {rootMargin: "200px"});
    }
    this.observer.observe(element);
  }

  unobserveSentinel(element) {
    if (this.observer !== null) {
      this.observer.unobserve(element);
    }
    if (this.sentinel === element) {
      this.sentinel = null;
      this.sentinelVisible = false;
    }
  }

  /**
   * Footer with the infinite-scroll sentinel and the manual "Load more" button.
   *
   * The button is also the fallback when `IntersectionObserver` is missing, when
   * auto-loading hit the cap, and after a failed page request.
   *
   * @returns {Array} Mithril children.
   */
  renderFooter() {
    const list = this.fsnodeList;
    if (!list.hasMore) {
      return [];
    }

    const manualOnly = list.elements.length >= AUTO_LOAD_MAX_ELEMENTS;
    const showButton = manualOnly
      || Boolean(list.loadMoreError)
      || typeof IntersectionObserver === "undefined";

    const children = [];
    if (list.isLoadingMore) {
      children.push(m("div.text-center.text-muted.my-2", "Loading more…"));
    }

    if (showButton) {
      // TODO: show `list.loadMoreError` via Toasts once they are implemented.
      children.push(m("div.text-center.my-2", m("button.btn.btn-outline-secondary.btn-sm", {
        type: "button",
        disabled: list.isLoadingMore,
        onclick: () => {
          const request = list.loadMore();
          m.redraw();
          request.then(() => m.redraw());
        },
      }, "Load more")));
    } else if (!list.isLoadingMore) {
      children.push(m("div.text-center.my-2", {
        oncreate: (sentinelVnode) => this.observeSentinel(sentinelVnode.dom),
        onremove: (sentinelVnode) => this.unobserveSentinel(sentinelVnode.dom),
      }, m("span.visually-hidden", "Loading more")));
    }

    return children;
  }

  view(vnode) {
    const { onRetry } = vnode.attrs;
    // Check if we are currently loading
    if (this.fsnodeList.is_loading) {
      return m("div.flex-grow-1 vh-100", [
        m("p.text-center mt-5", "Loading..")
      ]);
    }

    if (this.fsnodeList.has_error) {
      return m(FsNodeErrorView, {
        error: this.fsnodeList.error,
        onRetry,
      });
    }

    return m("div.flex-grow-1 my-md-2 my-1", [
      this.fsnodeList.current?.type !== "file" && m(FsNodeSortControl, {fsnodeList: this.fsnodeList}),

      // Empty State
      this.fsnodeList.elements.length === 0 && !this.fsnodeList.hasMore
        && m(this.EmptyListView, {fsnodeList: this.fsnodeList}),

      // List Mapping
      m("ul.list-group user-select-none", {
        role: "listbox",
        "aria-multiselectable": "true",
        "aria-keyshortcuts": "Control+A Meta+A",
      }, this.fsnodeList.elements.map((item) => (
        m(this.FsNodeChildView, this.childViewAttrs(vnode, item))
      ))),

      this.renderFooter(),
    ]);
  }
}
