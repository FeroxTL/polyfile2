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

const requireBreadcrumbs = (pathSegments, attrs = {}) => {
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
  };

  return {
    breadcrumbNodes,
    rendered: new BreadcrumbsView(vnode).view(vnode),
  };
};

describe("BreadcrumbsView", () => {
  it("renders the ancestor chain followed by the current node name", () => {
    const { rendered } = requireBreadcrumbs(["root", "sub"]);

    expect(collectBreadcrumbNames(rendered)).toEqual(["Files", "root", "sub"]);
  });

  it("renders only the root crumb at the top level", () => {
    const { rendered } = requireBreadcrumbs([]);

    expect(collectBreadcrumbNames(rendered)).toEqual(["Files"]);
  });

  it("passes the crumb node and path to the navigation handler", () => {
    const onNavigate = vi.fn();
    const { breadcrumbNodes, rendered } = requireBreadcrumbs(
      ["root", "sub"],
      { onNavigate },
    );
    const parentCrumb = collectBreadcrumbVnodes(rendered)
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
    }).view({ attrs: {} });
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
    }).view({ attrs: {} });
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
    }).view({ attrs: {} });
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
    }).view({ attrs: {} });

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
    }).view({ attrs: {} });
    const unknown = new BreadcrumbsView({
      attrs: {
        FsNodeList: {
          current: { name: "docs", owner: null, access: null },
          pathSegments: ["docs"],
          breadcrumbNodes: [{ name: "docs", id: "node-1" }],
        },
        getPublicUrl: (path) => `/files${path}`,
      },
    }).view({ attrs: {} });

    expect(JSON.stringify(writable)).not.toContain("fa-lock");
    expect(JSON.stringify(unknown)).not.toContain("fa-lock");
  });
});
