// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { BreadcrumbsView } from "../BreadcrumbsView";

const collectBreadcrumbNames = (node, names = []) => {
  if (node === null || typeof node === "undefined") {
    return names;
  }
  if (Array.isArray(node)) {
    node.forEach((child) => collectBreadcrumbNames(child, names));
    return names;
  }
  if (typeof node !== "object") {
    return names;
  }
  if (node.attrs && typeof node.attrs.name === "string") {
    names.push(node.attrs.name);
  }
  collectBreadcrumbNames(node.children, names);
  return names;
};

const collectBreadcrumbVnodes = (node, crumbs = []) => {
  if (node === null || typeof node === "undefined") {
    return crumbs;
  }
  if (Array.isArray(node)) {
    node.forEach((child) => collectBreadcrumbVnodes(child, crumbs));
    return crumbs;
  }
  if (typeof node !== "object") {
    return crumbs;
  }
  if (node.attrs && typeof node.attrs.index === "number") {
    crumbs.push(node);
  }
  collectBreadcrumbVnodes(node.children, crumbs);
  return crumbs;
};

const findVnode = (node, predicate) => {
  if (node === null || typeof node === "undefined" || typeof node !== "object") {
    return null;
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findVnode(child, predicate);
      if (found) {
        return found;
      }
    }
    return null;
  }
  if (predicate(node)) {
    return node;
  }
  return findVnode(node.children, predicate);
};

const createBreadcrumbs = (pathSegments, attrs = {}) => {
  const breadcrumbNodes = pathSegments.map((name, index) => ({
    name,
    id: `node-${index}`,
  }));
  const fsnodeList = {
    current: { name: pathSegments[pathSegments.length - 1] || "" },
    pathSegments,
    breadcrumbNodes,
  };
  const vnode = {
    attrs: {
      FsNodeList: fsnodeList,
      getPublicUrl: (path) => `/files${path}`,
      ...attrs,
    },
    state: {},
  };
  const instance = new BreadcrumbsView(vnode);

  return {
    breadcrumbNodes,
    instance,
    vnode,
  };
};

/* No layout in jsdom: crumb widths and the available row width are stubbed
   explicitly, matching the DOM shape the component renders (dots li first). */
const makeOl = (crumbWidths, { dotsWidth = 0, clientWidth = 1000 } = {}) => {
  const ol = document.createElement("ol");
  Object.defineProperty(ol, "clientWidth", { value: clientWidth });
  const dots = document.createElement("li");
  dots.className = "breadcrumb-item bc-dots";
  Object.defineProperty(dots, "offsetWidth", { value: dotsWidth });
  ol.appendChild(dots);
  crumbWidths.forEach((width) => {
    const li = document.createElement("li");
    li.className = "breadcrumb-item";
    Object.defineProperty(li, "offsetWidth", { value: width });
    li.scrollIntoView = vi.fn();
    ol.appendChild(li);
  });
  return ol;
};

const crumbElements = (dom) => [...dom.children].slice(1);

const findDotsButton = (rendered) => findVnode(
  rendered,
  (vn) => vn.attrs?.["aria-label"] === "Show hidden folders",
);

const openDotsMenu = (instance, vnode) => {
  findDotsButton(instance.view(vnode)).attrs.onclick({
    currentTarget: { getBoundingClientRect: () => ({ bottom: 24, left: 300 }) },
  });
};

/* Menu items are the route.Link vnodes nested inside each li; this Mithril
   build stores selector classes in attrs.className and leaves component
   children as plain arrays. */
const collectDropdownItems = (rendered) => {
  const menu = findVnode(
    rendered,
    (vn) => typeof vn.attrs?.className === "string" && vn.attrs.className.includes("dropdown-menu"),
  );
  return menu.children.map((li) => li.children[0]);
};

describe("BreadcrumbsView", () => {
  it("renders the ancestor chain followed by the current node name", () => {
    const { instance, vnode } = createBreadcrumbs(["root", "sub"]);

    expect(collectBreadcrumbNames(instance.view(vnode))).toEqual(["Files", "root", "sub"]);
  });

  it("carries the full crumb name in the title attribute", () => {
    const longName = `deep-${"x".repeat(250)}`;
    const { instance, vnode } = createBreadcrumbs([longName]);
    /* The crumbs are component vnodes; render each one to reach its `li`. */
    const crumbs = collectBreadcrumbVnodes(instance.view(vnode))
      .map((crumb) => crumb.tag.view({ attrs: crumb.attrs, children: crumb.children }));

    expect(crumbs.map((crumb) => crumb.attrs.title)).toEqual(["Files", longName]);
  });

  it("scrolls the active crumb into view so a deep path stays visible", () => {
    const { instance, vnode } = createBreadcrumbs(["root", "sub"]);
    const [ol] = instance.view(vnode).children;
    const dom = makeOl([40, 50]);

    ol.attrs.oncreate({ dom });
    ol.attrs.onupdate({ dom });

    expect(dom.lastElementChild.scrollIntoView).toHaveBeenCalledTimes(2);
    expect(dom.lastElementChild.scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  });

  it("keeps every crumb when the whole path fits", () => {
    const { instance, vnode } = createBreadcrumbs(["root", "sub", "deep"]);
    const [ol] = instance.view(vnode).children;
    const dom = makeOl([30, 60, 50, 40], { dotsWidth: 24, clientWidth: 200 });

    ol.attrs.oncreate({ dom });

    expect(instance.hiddenCount).toBe(0);
    expect([...dom.querySelectorAll(".bc-hide")]).toEqual([]);
    expect(dom.querySelector(".bc-dots").classList.contains("bc-dots-visible")).toBe(false);
  });

  it("hides only the crumbs that do not fit on the left", () => {
    const { instance, vnode } = createBreadcrumbs(["documents", "projects", "polyfile"]);
    const [ol] = instance.view(vnode).children;
    const dom = makeOl([40, 80, 70, 60], { dotsWidth: 24, clientWidth: 150 });

    ol.attrs.oncreate({ dom });

    /* 150px: the last two crumbs need 130px, the third pushes to 210px. */
    const crumbs = crumbElements(dom);
    expect(crumbs.slice(0, 3).every((li) => li.classList.contains("bc-hide"))).toBe(true);
    expect(crumbs[3].classList.contains("bc-hide")).toBe(false);
    expect(dom.querySelector(".bc-dots").classList.contains("bc-dots-visible")).toBe(true);
    expect(instance.hiddenCount).toBe(3);
  });

  it("reserves width for the dots so they never push the visible crumbs out", () => {
    const { instance, vnode } = createBreadcrumbs(["a", "b"]);
    const [ol] = instance.view(vnode).children;
    const dom = makeOl([100, 40, 20], { dotsWidth: 30, clientWidth: 90 });

    ol.attrs.oncreate({ dom });

    /* 74px available after the fit reserve: two crumbs fit without the dots
       (60px) but not three (80px); the 30px control drops the count to one,
       so the row still fits. */
    expect(instance.hiddenCount).toBe(2);
    expect(crumbElements(dom).filter((li) => !li.classList.contains("bc-hide"))).toHaveLength(1);
  });

  it("leaves a fit reserve so a razor-thin fit does not overflow", () => {
    const { instance, vnode } = createBreadcrumbs(["a", "b"]);
    const [ol] = instance.view(vnode).children;
    const dom = makeOl([50, 50], { dotsWidth: 20, clientWidth: 100 });

    ol.attrs.oncreate({ dom });

    /* The two crumbs together are exactly 100px — they would fit without the
       reserve, but the margin keeps a hairline overflow (and its scrollbar)
       from ever appearing. */
    expect(instance.hiddenCount).toBe(1);
    expect(dom.querySelector(".bc-dots").classList.contains("bc-dots-visible")).toBe(true);
  });

  it("keeps the current folder visible even when nothing fits", () => {
    const { instance, vnode } = createBreadcrumbs(["root", "deep"]);
    const [ol] = instance.view(vnode).children;
    const dom = makeOl([50, 60, 70], { dotsWidth: 24, clientWidth: 5 });

    ol.attrs.oncreate({ dom });

    const crumbs = crumbElements(dom);
    expect(crumbs[2].classList.contains("bc-hide")).toBe(false);
    expect(crumbs[0].classList.contains("bc-hide")).toBe(true);
    expect(dom.querySelector(".bc-dots").classList.contains("bc-dots-visible")).toBe(true);
    expect(instance.hiddenCount).toBe(2);
  });

  it("moves the separator suppression with the dots visibility", () => {
    const { instance, vnode } = createBreadcrumbs(["root", "sub"]);
    const [ol] = instance.view(vnode).children;

    const tight = makeOl([30, 40, 50], { dotsWidth: 24, clientWidth: 60 });
    ol.attrs.oncreate({ dom: tight });
    /* Dots visible: the separator chain starts at the control, nothing to fix. */
    expect(crumbElements(tight)[0].classList.contains("bc-nosep")).toBe(false);

    const roomy = makeOl([30, 40, 50], { dotsWidth: 24, clientWidth: 200 });
    ol.attrs.onupdate({ dom: roomy });
    /* Dots hidden: Bootstrap would still put a separator before the first
       crumb because of the hidden sibling. */
    expect(crumbElements(roomy)[0].classList.contains("bc-nosep")).toBe(true);
    expect(crumbElements(roomy)[1].classList.contains("bc-nosep")).toBe(false);
  });

  it("renders the dots control for every path that can hide a crumb", () => {
    const withSub = createBreadcrumbs(["sub"]);
    expect(JSON.stringify(withSub.instance.view(withSub.vnode))).toContain("bc-dots");

    const topLevel = createBreadcrumbs([]);
    expect(JSON.stringify(topLevel.instance.view(topLevel.vnode))).not.toContain("bc-dots");
  });

  it("opens the hidden-folders dropdown with the collapsed crumbs", () => {
    const onNavigate = vi.fn();
    const { breadcrumbNodes, instance, vnode } = createBreadcrumbs(
      ["documents", "projects"],
      { onNavigate },
    );
    const [ol] = instance.view(vnode).children;
    /* 100px: "documents" (94px) does not fit next to "projects" (70px) once
       the 24px dots are reserved, so both left crumbs go into the menu. */
    ol.attrs.oncreate({ dom: makeOl([30, 94, 70], { dotsWidth: 24, clientWidth: 100 }) });
    openDotsMenu(instance, vnode);
    expect(vnode.state.dotsMenu).not.toBeNull();

    const items = collectDropdownItems(instance.view(vnode));
    expect(items.map((item) => item.children[0])).toEqual(["Files", "documents"]);
    /* Each deeper hidden crumb sits a step right of the previous one. */
    expect(items[0].attrs.style["--bc-menu-indent"]).toBe("0rem");
    expect(items[1].attrs.style["--bc-menu-indent"]).toBe("0.75rem");

    items[1].attrs.onclick();
    expect(onNavigate).toHaveBeenCalledWith(breadcrumbNodes[0], "documents");
    expect(vnode.state.dotsMenu).toBeNull();
  });

  it("caps the menu indent so deep paths keep a readable name area", () => {
    const segments = Array.from({ length: 12 }, (_, index) => `dir-${index}`);
    const { instance, vnode } = createBreadcrumbs(segments);
    const [ol] = instance.view(vnode).children;
    /* Every crumb is wider than the row, so only the last one stays visible
       and the other 11 land in the menu. */
    ol.attrs.oncreate({
      dom: makeOl(segments.map(() => 200), { dotsWidth: 24, clientWidth: 150 }),
    });
    openDotsMenu(instance, vnode);
    const items = collectDropdownItems(instance.view(vnode));

    expect(items).toHaveLength(11);
    expect(items[1].attrs.style["--bc-menu-indent"]).toBe("0.75rem");
    /* The step stops at level 8 (6rem) instead of growing with the path. */
    expect(items[7].attrs.style["--bc-menu-indent"]).toBe("5.25rem");
    expect(items[8].attrs.style["--bc-menu-indent"]).toBe("6rem");
    expect(items[10].attrs.style["--bc-menu-indent"]).toBe("6rem");
  });

  it("closes the dropdown on a click outside the control", () => {
    const { instance, vnode } = createBreadcrumbs(["root", "sub", "deep"]);
    const [ol] = instance.view(vnode).children;
    ol.attrs.oncreate({ dom: makeOl([30, 40, 50, 60], { dotsWidth: 24, clientWidth: 200 }) });
    openDotsMenu(instance, vnode);
    expect(vnode.state.dotsMenu).not.toBeNull();

    instance.oncreate({ dom: null });
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(vnode.state.dotsMenu).toBeNull();
    instance.onremove();
  });

  it("renders only the root crumb at the top level", () => {
    const { instance, vnode } = createBreadcrumbs([]);

    expect(collectBreadcrumbNames(instance.view(vnode))).toEqual(["Files"]);
  });

  it("passes the crumb node and path to the navigation handler", () => {
    const onNavigate = vi.fn();
    const { breadcrumbNodes, instance, vnode } = createBreadcrumbs(
      ["root", "sub"],
      { onNavigate },
    );
    const parentCrumb = collectBreadcrumbVnodes(instance.view(vnode))
      .find((crumb) => crumb.attrs.name === "root");

    expect(parentCrumb.attrs.node).toBe(breadcrumbNodes[0]);

    parentCrumb.attrs.onNavigate(parentCrumb.attrs.node, "root");
    expect(onNavigate).toHaveBeenCalledWith(breadcrumbNodes[0], "root");
  });

  it("shows the shared-with badge for the owner's shared folder", () => {
    const sharedList = {
      current: {
        name: "shared-root",
        owner: null,
        access: null,
        shared_with_count: 2,
      },
      pathSegments: ["shared-root"],
      breadcrumbNodes: [{ name: "shared-root", id: "node-0" }],
    };
    const rendered = new BreadcrumbsView({
      attrs: { FsNodeList: sharedList, getPublicUrl: (path) => `/files${path}` },
      state: {},
    }).view({ attrs: {}, state: {} });
    const text = JSON.stringify(rendered);

    expect(text).toContain("fa-user-group");
    expect(text).toContain('"2"');
  });

  it("shows the owner chip for shared and linked current nodes", () => {
    const sharedList = {
      current: {
        name: "S",
        owner: "Alice",
        access: { is_shared: true, is_link: true },
      },
      pathSegments: ["S"],
      breadcrumbNodes: [{ name: "S", id: "node-0" }],
    };
    const sharedRendered = new BreadcrumbsView({
      attrs: { FsNodeList: sharedList, getPublicUrl: (path) => `/files${path}` },
      state: {},
    }).view({ attrs: {}, state: {} });
    expect(JSON.stringify(sharedRendered)).toContain("Alice");

    const ownList = {
      current: {
        name: "docs",
        owner: null,
        access: null,
      },
      pathSegments: ["docs"],
      breadcrumbNodes: [{ name: "docs", id: "node-1" }],
    };
    const ownRendered = new BreadcrumbsView({
      attrs: { FsNodeList: ownList, getPublicUrl: (path) => `/files${path}` },
      state: {},
    }).view({ attrs: {}, state: {} });
    expect(JSON.stringify(ownRendered)).not.toContain("fa-user");
  });

  it("shows the read-only lock chip when the server denies writes", () => {
    const readOnlyList = {
      current: {
        name: "shared-root",
        owner: null,
        access: { role: "viewer", can_write: false },
      },
      pathSegments: ["shared-root"],
      breadcrumbNodes: [{ name: "shared-root", id: "node-0" }],
    };
    const rendered = new BreadcrumbsView({
      attrs: { FsNodeList: readOnlyList, getPublicUrl: (path) => `/files${path}` },
      state: {},
    }).view({ attrs: {}, state: {} });

    expect(JSON.stringify(rendered)).toContain("fa-lock");
    expect(JSON.stringify(rendered)).toContain("This folder is read-only");
  });

  it("does not show the lock chip for writable folders and unknown access", () => {
    const writable = new BreadcrumbsView({
      attrs: {
        FsNodeList: {
          current: {
            name: "docs",
            owner: null,
            access: { role: "owner", can_write: true },
          },
          pathSegments: ["docs"],
          breadcrumbNodes: [{ name: "docs", id: "node-1" }],
        },
        getPublicUrl: (path) => `/files${path}`,
      },
      state: {},
    }).view({ attrs: {}, state: {} });
    const unknown = new BreadcrumbsView({
      attrs: {
        FsNodeList: {
          current: { name: "docs", owner: null, access: null },
          pathSegments: ["docs"],
          breadcrumbNodes: [{ name: "docs", id: "node-1" }],
        },
        getPublicUrl: (path) => `/files${path}`,
      },
      state: {},
    }).view({ attrs: {}, state: {} });

    expect(JSON.stringify(writable)).not.toContain("fa-lock");
    expect(JSON.stringify(unknown)).not.toContain("fa-lock");
  });
});