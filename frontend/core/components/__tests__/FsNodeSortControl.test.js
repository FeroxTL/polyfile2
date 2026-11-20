import { describe, expect, it, vi } from "vitest";
import m from "mithril";

import { FsNodeSortControl, SORT_OPTIONS, parseSortValue } from "../FsNodeSortControl";

const findAll = (node, predicate, result = []) => {
  if (node === null || typeof node === "undefined") {
    return result;
  }
  if (Array.isArray(node)) {
    node.forEach((child) => findAll(child, predicate, result));
    return result;
  }
  if (typeof node !== "object") {
    return result;
  }
  if (predicate(node)) {
    result.push(node);
  }
  findAll(node.children, predicate, result);
  return result;
};

const render = (fsnodeList) => {
  const vnode = { attrs: { fsnodeList } };
  return FsNodeSortControl.view(vnode);
};

describe("FsNodeSortControl", () => {
  it("offers every sort field in both directions", () => {
    const rendered = render({ sort: "name", order: "asc", is_loading: false });
    const options = findAll(rendered, (node) => node.tag === "option");

    expect(options.map((option) => option.attrs.value)).toEqual([
      "name:asc",
      "name:desc",
      "size:asc",
      "size:desc",
      "created_at:asc",
      "created_at:desc",
      "modified_at:asc",
      "modified_at:desc",
    ]);
    expect(SORT_OPTIONS).toHaveLength(4);
  });

  it("reflects the current sort and order", () => {
    const rendered = render({ sort: "modified_at", order: "desc", is_loading: false });
    const [select] = findAll(rendered, (node) => node.tag === "select");

    expect(select.attrs.value).toBe("modified_at:desc");
  });

  it("reloads the listing through setSort on change", () => {
    vi.spyOn(m, "redraw").mockImplementation(() => null);
    const fsnodeList = {
      sort: "name",
      order: "asc",
      is_loading: false,
      setSort: vi.fn(),
    };
    const rendered = render(fsnodeList);
    const [select] = findAll(rendered, (node) => node.tag === "select");

    select.attrs.onchange({ target: { value: "size:desc" } });

    expect(fsnodeList.setSort).toHaveBeenCalledWith("size", "desc");
  });

  it("is disabled while the first page is loading", () => {
    const rendered = render({ sort: "name", order: "asc", is_loading: true });
    const [select] = findAll(rendered, (node) => node.tag === "select");

    expect(select.attrs.disabled).toBe(true);
  });

  it("parses the select value", () => {
    expect(parseSortValue("created_at:desc")).toEqual({
      sort: "created_at",
      order: "desc",
    });
  });
});
