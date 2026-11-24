// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { SearchDashboardView } from "../SearchDashboardView";
import { SearchFsNodeList } from "../../services/SearchFsNodeList";
import {
  SORT_FIELDS,
  SORT_ORDERS,
} from "../../constants/search";

vi.mock("../../components/DashboardShell", () => ({
  DashboardShell: {
    view: (vnode) => m("div", vnode.children),
  },
}));

let root = null;

const render = (component, attrs = {}) => {
  root = document.createElement("div");
  document.body.appendChild(root);
  m.mount(root, { view: () => m(component, attrs) });
  return root;
};

const setSearchUrl = (search) => {
  delete window.location;
  window.location = new URL(`https://example.com/search${search}`);
};

const resetSearchService = () => {
  SearchFsNodeList.query = "";
  SearchFsNodeList.nodeType = null;
  SearchFsNodeList.mimeGroup = null;
  SearchFsNodeList.modifiedPreset = null;
  SearchFsNodeList.modifiedAfter = null;
  SearchFsNodeList.modifiedBefore = null;
  SearchFsNodeList.sort = SORT_FIELDS.NAME;
  SearchFsNodeList.order = SORT_ORDERS.ASC;
  SearchFsNodeList.results = [];
  SearchFsNodeList.nextCursor = null;
  SearchFsNodeList.isLoading = false;
  SearchFsNodeList.isLoadingMore = false;
  SearchFsNodeList.error = null;
};

const mockSearch = () => {
  vi.spyOn(SearchFsNodeList, "search").mockImplementation(() => {
    if (!SearchFsNodeList.query.trim()) {
      SearchFsNodeList.results = [];
      SearchFsNodeList.nextCursor = null;
    }
    SearchFsNodeList.isLoading = false;
    return Promise.resolve();
  });
};

describe("SearchDashboardView", () => {
  beforeEach(() => {
    resetSearchService();
    vi.spyOn(window.history, "replaceState").mockImplementation(vi.fn());
    mockSearch();
  });

  afterEach(() => {
    root?.remove();
    vi.restoreAllMocks();
  });

  it("renders the initial empty state", () => {
    setSearchUrl("");
    const element = render(SearchDashboardView);

    expect(element.textContent).toContain("Enter a query to start searching.");
  });

  it("clears previous results when returning to an empty search page", () => {
    setSearchUrl("");
    SearchFsNodeList.results = [{ id: "1", name: "previous.txt", type: "file" }];
    const element = render(SearchDashboardView);

    expect(SearchFsNodeList.search).toHaveBeenCalled();
    expect(element.textContent).toContain("Enter a query to start searching.");
    expect(element.textContent).not.toContain("previous.txt");
  });

  it("renders the search input", () => {
    setSearchUrl("");
    const element = render(SearchDashboardView);
    const input = element.querySelector("input[type='search']");

    expect(input).not.toBeNull();
    expect(input.placeholder).toBe("Search files and folders");
  });

  it("renders filter dropdowns", () => {
    setSearchUrl("");
    const element = render(SearchDashboardView);

    expect(element.querySelector('[data-filter-dropdown="Type"]')).not.toBeNull();
    expect(element.querySelector('[data-filter-dropdown="Modified"]')).not.toBeNull();
    expect(element.querySelector('[data-filter-dropdown="Sort"]')).not.toBeNull();
  });

  it("shows the no-results message after a search without results", () => {
    setSearchUrl("?q=nothing");
    const element = render(SearchDashboardView);

    expect(element.textContent).toContain("No results found.");
  });

  it("renders search results", () => {
    setSearchUrl("?q=report");
    SearchFsNodeList.results = [
      { id: "1", name: "report.txt", type: "file", parent: { name: "Documents" } },
      { id: "2", name: "reports", type: "directory", parent: { name: "Work" } },
    ];
    const element = render(SearchDashboardView);

    expect(element.textContent).toContain("report.txt");
    expect(element.textContent).toContain("reports");
    expect(element.textContent).toContain("Documents");
    expect(element.textContent).toContain("Work");
  });

  it("shows a load-more button when there are more results", () => {
    setSearchUrl("?q=report");
    SearchFsNodeList.results = [{ id: "1", name: "report.txt", type: "file" }];
    SearchFsNodeList.nextCursor = "cursor1";
    const element = render(SearchDashboardView);

    expect(element.textContent).toContain("Load more");
  });

  it("shows a clear filters button when filters are active", () => {
    setSearchUrl("?q=report&type=file");
    const element = render(SearchDashboardView);

    expect(element.textContent).toContain("Clear filters");
  });

  it("does not show a clear filters button when no filters are active", () => {
    setSearchUrl("?q=report");
    const element = render(SearchDashboardView);

    expect(element.textContent).not.toContain("Clear filters");
  });
});
