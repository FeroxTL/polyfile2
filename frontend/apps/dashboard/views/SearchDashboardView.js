import m from "mithril";
import { DashboardShell } from "../components/DashboardShell";
import {
  SearchFsNodeList,
  SearchFsNodeListService,
} from "../services/SearchFsNodeList";
import { FilterDropdown } from "../components/search/FilterDropdown";
import { TypeFilterDropdown } from "../components/search/TypeFilterDropdown";
import { ModifiedFilterDropdown } from "../components/search/ModifiedFilterDropdown";
import { SearchResultItem } from "../components/search/SearchResultItem";
import {
  NODE_TYPES,
  SORT_FIELDS,
  SORT_ORDERS,
} from "../constants/search";

const FILTER_LABELS = {
  modified: "Modified",
  sort: "Sort",
};

const SORT_LABELS = {
  [`${SORT_FIELDS.NAME}_${SORT_ORDERS.ASC}`]: "Name: A → Z",
  [`${SORT_FIELDS.NAME}_${SORT_ORDERS.DESC}`]: "Name: Z → A",
  [`${SORT_FIELDS.SIZE}_${SORT_ORDERS.ASC}`]: "Size: smallest first",
  [`${SORT_FIELDS.SIZE}_${SORT_ORDERS.DESC}`]: "Size: largest first",
  [`${SORT_FIELDS.CREATED_AT}_${SORT_ORDERS.ASC}`]: "Created: oldest first",
  [`${SORT_FIELDS.CREATED_AT}_${SORT_ORDERS.DESC}`]: "Created: newest first",
  [`${SORT_FIELDS.MODIFIED_AT}_${SORT_ORDERS.ASC}`]: "Modified: oldest first",
  [`${SORT_FIELDS.MODIFIED_AT}_${SORT_ORDERS.DESC}`]: "Modified: newest first",
};

/**
 * Search results page.
 */
export const SearchDashboardView = {
  oninit() {
    const urlParams = SearchFsNodeListService.readUrlParams();
    SearchFsNodeList.setFromUrlParams(urlParams);
    SearchFsNodeList.search();
  },

  view() {
    const hasResults = SearchFsNodeList.results.length > 0;
    const sortKey = `${SearchFsNodeList.sort}_${SearchFsNodeList.order}`;
    const typeFilterValue = SearchFsNodeList.nodeType === NODE_TYPES.DIRECTORY
      ? NODE_TYPES.DIRECTORY
      : SearchFsNodeList.mimeGroup || SearchFsNodeList.nodeType;

    return m(DashboardShell, { activeId: "search" }, [
      m("h4.mb-3", "Search"),

      // Search input
      m(".input-group.mb-3", [
        m("span.input-group-text", m("i.fa.fa-search")),
        m("input.form-control", {
          type: "search",
          placeholder: "Search files and folders",
          value: SearchFsNodeList.query,
          oninput: (e) => {
            SearchFsNodeList.query = e.target.value;
          },
          onkeydown: (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              SearchFsNodeList.search();
            }
          },
        }),
        m("button.btn.btn-primary", {
          type: "button",
          disabled: SearchFsNodeList.isLoading,
          onclick: () => SearchFsNodeList.search(),
        }, "Search"),
      ]),

      // Filters
      m(".d-flex.flex-wrap.align-items-center.mb-3", [
        m(TypeFilterDropdown, {
          value: typeFilterValue,
          onSelect: (value) => SearchFsNodeList.setTypeFilter(value),
          onClear: () => SearchFsNodeList.setTypeFilter(null),
        }),
        m(ModifiedFilterDropdown, {
          value: SearchFsNodeList.modifiedPreset,
          onSelect: (value) => SearchFsNodeList.setModifiedPreset(value),
          onClear: () => SearchFsNodeList.setModifiedPreset(null),
          onCustomSelect: (after, before) => SearchFsNodeList.setModifiedCustomRange(after, before),
        }),
        m(FilterDropdown, {
          label: FILTER_LABELS.sort,
          value: sortKey,
          options: SORT_LABELS,
          onSelect: (value) => {
            const lastUnderscore = value.lastIndexOf("_");
            const sort = value.slice(0, lastUnderscore);
            const order = value.slice(lastUnderscore + 1);
            SearchFsNodeList.setSort(sort, order);
          },
        }),
        SearchFsNodeList.hasActiveFilters && m("button.btn.btn-outline-secondary.mb-2", {
          type: "button",
          onclick: () => SearchFsNodeList.clearFilters(),
        }, "Clear filters"),
      ]),

      // Loading state
      SearchFsNodeList.isLoading && m("p.text-center.mt-5", "Loading…"),

      // Error state
      SearchFsNodeList.error && m(".alert.alert-danger", "Search failed. Please try again."),

      // Empty state
      !SearchFsNodeList.isLoading && !SearchFsNodeList.error && !hasResults
        && SearchFsNodeList.query.trim()
        && m("p.text-center.text-muted.mt-5", "No results found."),

      // Initial empty state
      !SearchFsNodeList.isLoading && !SearchFsNodeList.error && !SearchFsNodeList.query.trim()
        && m("p.text-center.text-muted.mt-5", "Enter a query to start searching."),

      // Results
      hasResults && m("ul.list-group.user-select-none", {
        role: "listbox",
      }, SearchFsNodeList.results.map((fsNode) => m(SearchResultItem, { fsNode }))),

      // Load more
      hasResults && SearchFsNodeList.hasMore && m(".text-center.my-3", [
        m("button.btn.btn-outline-secondary.btn-sm", {
          type: "button",
          disabled: SearchFsNodeList.isLoadingMore,
          onclick: () => SearchFsNodeList.loadMore(),
        }, SearchFsNodeList.isLoadingMore ? "Loading…" : "Load more"),
      ]),
    ]);
  },
};
