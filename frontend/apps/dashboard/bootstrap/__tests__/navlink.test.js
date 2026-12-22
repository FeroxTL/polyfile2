// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import m from "mithril";

import { NavLink } from "../navlink";

const renderLink = (attrs) => {
  const root = document.createElement("div");
  m.render(root, m(NavLink, attrs));
  return root.firstChild;
};

describe("NavLink", () => {
  it("renders a plain <a> when no internal link is requested", () => {
    // A Django admin URL or an external href must navigate the whole document.
    const dom = renderLink({ href: "/admin/", class: "text-body" });

    expect(dom.tagName).toBe("A");
    expect(dom.getAttribute("href")).toBe("/admin/");
    expect(dom.classList.contains("nav-link")).toBe(true);
  });

  it("renders a route link when internal is true", () => {
    // Mithril's m.route.Link prefixes the href with "#!" so the browser never
    // performs a real navigation for an in-app route.
    const dom = renderLink({ href: "/settings/appearance", internal: true });

    expect(dom.tagName).toBe("A");
    expect(dom.getAttribute("href")).toContain("#!");
  });

  it("falls back to # when no href is provided", () => {
    const dom = renderLink({});
    expect(dom.getAttribute("href")).toBe("#");
  });

  it("does not hijack navigation by default (the safe direction)", () => {
    // Forgetting `internal` must degrade to a normal link, never to a router
    // call the app cannot resolve. This is what let /settings/appearance reload
    // the page when it was missing from an allow-list.
    const dom = renderLink({ href: "/files/", class: "" });
    expect(dom.getAttribute("href")).toBe("/files/");
  });
});
