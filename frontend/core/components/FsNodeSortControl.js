import m from "mithril";

/**
 * Sort dropdown shared by the dashboard and public share listings.
 *
 * The value is a `sort:order` pair, matching the query params of the listing
 * API. The state lives in the list service, so it survives navigation between
 * directories and resets on a full page reload.
 */
export const SORT_OPTIONS = [
  {
    label: "Name",
    options: [
      { value: "name:asc", label: "Ascending" },
      { value: "name:desc", label: "Descending" },
    ],
  },
  {
    label: "Size",
    options: [
      { value: "size:asc", label: "Smallest first" },
      { value: "size:desc", label: "Largest first" },
    ],
  },
  {
    label: "Created",
    options: [
      { value: "created_at:asc", label: "Oldest first" },
      { value: "created_at:desc", label: "Newest first" },
    ],
  },
  {
    label: "Modified",
    options: [
      { value: "modified_at:asc", label: "Oldest first" },
      { value: "modified_at:desc", label: "Newest first" },
    ],
  },
];

/**
 * Parse a `sort:order` value into its parts.
 *
 * @param {string} value - Option value.
 * @returns {{sort: string, order: string}} Parsed value.
 */
export const parseSortValue = (value) => {
  const [sort, order] = value.split(":");
  return { sort, order };
};

/**
 * Sort control for `FsNodeListView`.
 *
 * @param {Object} vnode - Component vnode.
 * @param {Object} vnode.attrs.fsnodeList - Listing service with `sort`, `order`
 *   and `setSort()`.
 * @param {Object} [vnode.attrs.trailing] - Optional vnode rendered right-aligned
 *   (e.g. the file view mode switcher).
 * @returns {Object} Mithril component.
 */
export const FsNodeSortControl = {
  view(vnode) {
    const { fsnodeList, trailing } = vnode.attrs;
    const value = `${fsnodeList.sort}:${fsnodeList.order}`;

    return m("div.d-flex.align-items-center.gap-2.mb-2", [
      // Below md the label is hidden: the row has no room for it, and the
      // select carries the same name for assistive tech instead.
      m("label.form-label.mb-0.d-none.d-md-block", { for: "fsnode-sort" }, "Sort by"),
      m(
        "select#fsnode-sort.form-select.form-select-sm.w-auto",
        {
          "aria-label": "Sort by",
          value,
          disabled: fsnodeList.is_loading,
          onchange: (event) => {
            const { sort, order } = parseSortValue(event.target.value);
            fsnodeList.setSort(sort, order);
            m.redraw();
          },
        },
        SORT_OPTIONS.map((group) => m(
          "optgroup",
          { label: group.label },
          group.options.map((option) => m(
            "option",
            { value: option.value },
            option.label,
          )),
        )),
      ),
      trailing && m("div.ms-auto", trailing),
    ]);
  },
};
