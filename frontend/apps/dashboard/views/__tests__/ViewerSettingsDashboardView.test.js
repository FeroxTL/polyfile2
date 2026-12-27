// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { ViewerSettingsDashboardView } from "../ViewerSettingsDashboardView";

const STORAGE_KEY = "polyfile.imageViewerLoadOriginalOnZoom";
let storageData = {};
let root = null;

const renderView = () => {
  root = document.createElement("div");
  document.body.appendChild(root);
  m.render(root, m(ViewerSettingsDashboardView));
  return root;
};

beforeEach(() => {
  storageData = {};
  vi.stubGlobal("localStorage", {
    getItem: (key) => (key in storageData ? storageData[key] : null),
    setItem: (key, value) => {
      storageData[key] = value;
    },
  });
});

afterEach(() => {
  m.render(root, []);
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("ViewerSettingsDashboardView", () => {
  it("renders the switch checked by default", () => {
    renderView();

    const checkbox = root.querySelector('input[type="checkbox"]');
    expect(checkbox.checked).toBe(true);
  });

  it("persists the unchecked state", () => {
    renderView();
    const checkbox = root.querySelector('input[type="checkbox"]');

    checkbox.click();
    m.redraw.sync();

    expect(storageData[STORAGE_KEY]).toBe("false");
    expect(checkbox.checked).toBe(false);
  });

  it("restores a stored disabled preference", () => {
    storageData[STORAGE_KEY] = "false";
    renderView();

    expect(root.querySelector('input[type="checkbox"]').checked).toBe(false);
  });
});