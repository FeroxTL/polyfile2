// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";
import { FILE_VIEW_MODES } from "@polyfile/core/components/FsNodeListView";
import { FileViewModeControl } from "../FileViewModeControl";

const STORAGE_KEY = "polyfile.fileViewMode";
let storageData = {};
let root = null;

const renderControl = () => {
  root = document.createElement("div");
  document.body.appendChild(root);
  m.mount(root, { view: () => m(FileViewModeControl) });
  return root;
};

const click = (element) => {
  element.click();
  m.redraw.sync();
};

const desktopGroup = () => root.querySelector(".btn-group");
const mobileWrapper = () => root.querySelector("[data-view-mode-menu]");
const mobileTrigger = () => mobileWrapper().querySelector("button");
const menu = () => mobileWrapper().querySelector("ul.dropdown-menu");
const menuItems = () => Array.from(menu().querySelectorAll(".dropdown-item"));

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("FileViewModeControl", () => {
  it("renders one button per view mode in the desktop group", () => {
    renderControl();

    expect(desktopGroup().querySelectorAll("button")).toHaveLength(FILE_VIEW_MODES.length);
  });

  it("defaults to the contents mode when nothing is stored", () => {
    renderControl();
    const [firstButton] = desktopGroup().querySelectorAll("button");

    expect(firstButton.getAttribute("aria-pressed")).toBe("true");
    expect(firstButton.className).toContain("active");
  });

  it("marks the stored mode as pressed", () => {
    storageData[STORAGE_KEY] = "icons";
    renderControl();
    const buttons = desktopGroup().querySelectorAll("button");
    const iconsIndex = FILE_VIEW_MODES.indexOf("icons");

    expect(buttons[iconsIndex].getAttribute("aria-pressed")).toBe("true");
    expect(buttons[0].getAttribute("aria-pressed")).toBe("false");
  });

  it("saves the clicked mode", () => {
    renderControl();
    const buttons = desktopGroup().querySelectorAll("button");

    buttons[2].click();

    expect(storageData[STORAGE_KEY]).toBe(FILE_VIEW_MODES[2]);
  });

  it("collapses to a single dropdown trigger below md", () => {
    storageData[STORAGE_KEY] = "icons";
    renderControl();
    const wrapper = mobileWrapper();
    const trigger = mobileTrigger();

    expect(wrapper.className).toContain("d-md-none");
    expect(trigger.className).toContain("dropdown-toggle");
    expect(trigger.querySelector(".fa-table-cells")).not.toBeNull();
    expect(trigger.getAttribute("aria-label")).toContain("Icons");
    expect(menu().className).not.toContain("show");
  });

  it("opens the menu on trigger click", () => {
    renderControl();

    click(mobileTrigger());

    expect(menu().className).toContain("show");
    expect(menuItems()).toHaveLength(FILE_VIEW_MODES.length);
  });

  it("marks the current mode in the menu", () => {
    storageData[STORAGE_KEY] = "tiles";
    renderControl();

    const tilesItem = menuItems()[FILE_VIEW_MODES.indexOf("tiles")];
    expect(tilesItem.className).toContain("active");
    expect(tilesItem.getAttribute("aria-current")).toBe("true");
  });

  it("saves the clicked menu mode and closes the menu", () => {
    renderControl();

    click(mobileTrigger());
    click(menuItems()[1]);

    expect(storageData[STORAGE_KEY]).toBe(FILE_VIEW_MODES[1]);
    expect(menu().className).not.toContain("show");
  });

  it("closes the menu on an outside click", () => {
    renderControl();

    click(mobileTrigger());
    expect(menu().className).toContain("show");

    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    m.redraw.sync();

    expect(menu().className).not.toContain("show");
  });
});