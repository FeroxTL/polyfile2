// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";
import { FILE_VIEW_MODES } from "@polyfile/core/components/FsNodeListView";
import { FileViewModeControl } from "../FileViewModeControl";

const STORAGE_KEY = "polyfile.fileViewMode";
let storageData = {};

const renderControl = () => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  m.render(root, m(FileViewModeControl));
  return Array.from(root.querySelectorAll("button"));
};

beforeEach(() => {
  storageData = {};
  vi.stubGlobal("localStorage", {
    getItem: (key) => (key in storageData ? storageData[key] : null),
    setItem: (key, value) => {
      storageData[key] = value;
    },
  });
  vi.spyOn(m, "redraw").mockImplementation(() => null);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("FileViewModeControl", () => {
  it("renders one button per view mode", () => {
    expect(renderControl()).toHaveLength(FILE_VIEW_MODES.length);
  });

  it("defaults to the contents mode when nothing is stored", () => {
    const [firstButton] = renderControl();

    expect(firstButton.getAttribute("aria-pressed")).toBe("true");
    expect(firstButton.className).toContain("active");
  });

  it("marks the stored mode as pressed", () => {
    storageData[STORAGE_KEY] = "icons";
    const buttons = renderControl();
    const iconsIndex = FILE_VIEW_MODES.indexOf("icons");

    expect(buttons[iconsIndex].getAttribute("aria-pressed")).toBe("true");
    expect(buttons[0].getAttribute("aria-pressed")).toBe("false");
  });

  it("saves the clicked mode and redraws", () => {
    const buttons = renderControl();

    buttons[2].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    expect(storageData[STORAGE_KEY]).toBe(FILE_VIEW_MODES[2]);
    expect(m.redraw).toHaveBeenCalled();
  });
});
