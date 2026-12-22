// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import m from "mithril";

import { FsNodeHeaderView } from "../FsNodeHeaderView";

let root = null;

const renderHeader = (attrs = {}) => m(FsNodeHeaderView, {
  FsNodeList: {
    current: { name: "docs" },
    pathSegments: ["docs"],
    breadcrumbNodes: [{ name: "docs", id: "node-0" }],
  },
  getPublicUrl: (path) => `/files${path}`,
  ...attrs,
});

describe("FsNodeHeaderView", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="root"></div>';
    root = document.getElementById("root");
  });

  it("renders breadcrumbs inside the shared header card", () => {
    m.render(root, renderHeader());
    const card = root.querySelector(".card.fsnode-header");
    const body = card.querySelector(".fsnode-header__body");

    expect(card.classList.contains("text-bg-dark")).toBe(false);
    expect(card.classList.contains("sticky-top")).toBe(false);
    expect(body.textContent).toContain("Files");
    expect(body.textContent).toContain("docs");
  });

  it("reuses the same card when the selection actionbar replaces breadcrumbs", () => {
    m.render(root, renderHeader());
    const card = root.querySelector(".card.fsnode-header");

    m.render(root, renderHeader({ actionbar: m("div", "selected item") }));
    const updatedCard = root.querySelector(".card.fsnode-header");

    expect(updatedCard).toBe(card);
    expect(updatedCard.classList.contains("text-bg-dark")).toBe(true);
    expect(updatedCard.classList.contains("sticky-top")).toBe(true);
    expect(updatedCard.querySelector(".fsnode-header__body").textContent)
      .toContain("selected item");
    expect(updatedCard.textContent).not.toContain("Files");
  });
});
