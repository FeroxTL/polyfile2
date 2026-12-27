// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { FILES_DASHBOARD_URL, SETTINGS_DASHBOARD_URL } from "../../constants/endpoints";
import { SettingsShell } from "../SettingsShell";
import { SettingsSidebar } from "../SettingsSidebar";

const clickBackToFiles = (attrs) => {
  const routeSet = vi.spyOn(m.route, "set").mockImplementation(vi.fn());
  const root = document.createElement("div");
  document.body.appendChild(root);
  m.render(root, m(SettingsSidebar, attrs));
  // The back control is the nav-link button carrying aria-label="Back to files".
  const button = root.querySelector('button[aria-label="Back to files"]');
  button.click();

  return routeSet;
};

describe("SettingsShell sidebar back-to-files navigation", () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => (document.body.innerHTML = ""));

  it("navigates to the clean /files root, not a literal route pattern", () => {
    const routeSet = clickBackToFiles({ activeId: "security" });

    // Passing FILES_DASHBOARD_URL without params would set an href of
    // "/files:path..."; supplying `path: ""` builds "/files" instead.
    expect(routeSet).toHaveBeenCalledWith(FILES_DASHBOARD_URL, { path: "" });
    expect(routeSet.mock.calls[0][1].path).toBe("");
  });

  it("renders section icons with separated classes and aria-hidden", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    m.render(root, m(SettingsSidebar, { activeId: "security" }));

    const icon = root.querySelector("ul.nav li a.nav-link i.fa");
    // `[aria-hidden=...]` inside a `class` string is not an attribute; it must
    // live in the Mithril selector, and margin classes must be space-separated.
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(icon.classList.contains("me-2")).toBe(true);
    expect(icon.classList.contains("fa-shield-halved")).toBe(true);
  });
});

describe("SettingsShell mobile header back button", () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => (document.body.innerHTML = ""));

  const clickMobileBack = (attrs) => {
    const routeSet = vi.spyOn(m.route, "set").mockImplementation(vi.fn());
    const root = document.createElement("div");
    document.body.appendChild(root);
    m.render(root, m(SettingsShell, attrs));
    // The mobile header is the shell's only <nav>; the sidebar back link is a
    // plain button outside it.
    const button = root.querySelector('nav button[aria-label^="Back"]');
    button.click();

    return routeSet;
  };

  it("climbs to the settings index from a section page", () => {
    const routeSet = clickMobileBack({ activeId: "appearance" });

    // A section page is one level below the index, so "back" must not skip it
    // and dump the user on /files.
    expect(routeSet).toHaveBeenCalledWith(SETTINGS_DASHBOARD_URL, null);
  });

  it("returns to the file manager from the index itself", () => {
    const routeSet = clickMobileBack({});

    expect(routeSet).toHaveBeenCalledWith(FILES_DASHBOARD_URL, { path: "" });
  });
});