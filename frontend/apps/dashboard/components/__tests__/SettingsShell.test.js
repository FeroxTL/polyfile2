// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { FILES_DASHBOARD_URL } from "../../constants/endpoints";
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

describe("SettingsShell back-to-files navigation", () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => (document.body.innerHTML = ""));

  it("navigates to the clean /files root, not a literal route pattern", () => {
    const routeSet = clickBackToFiles({ activeId: "security" });

    // Passing FILES_DASHBOARD_URL without params would set an href of
    // "/files:path..."; supplying `path: ""` builds "/files" instead.
    expect(routeSet).toHaveBeenCalledWith(FILES_DASHBOARD_URL, { path: "" });
    expect(routeSet.mock.calls[0][1].path).toBe("");
  });
});
