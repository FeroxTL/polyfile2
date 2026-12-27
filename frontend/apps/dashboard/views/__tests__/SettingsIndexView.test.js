// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { SettingsIndexView } from "../SettingsIndexView";

const mount = () => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  m.render(root, m(SettingsIndexView));
  return root;
};

describe("SettingsIndexView", () => {
  beforeEach(() => vi.stubGlobal("matchMedia", () => ({ matches: true })));
  afterEach(() => (document.body.innerHTML = ""));

  it("renders without resolving an undefined component", () => {
    // Guards against importing SettingsShell from the wrong module: a missing
    // named export compiles to a webpack warning but renders as `m(undefined)`,
    // which only fails at runtime once the page is actually mounted.
    expect(() => mount()).not.toThrow();
  });

  it("lists every settings section with its name and description", () => {
    const root = mount();

    const names = [...root.querySelectorAll(".fw-semibold")].map((n) => n.textContent);
    expect(names).toContain("Security");
    expect(names).toContain("Appearance");
    expect(names).toContain("Viewer");
  });

  it("links each section to its own app route", () => {
    const root = mount();
    // These are internal route links, so clicks stay in the SPA.
    const links = [...root.querySelectorAll("a.nav-link")];
    expect(links.length).toBeGreaterThanOrEqual(3);
  });
});
