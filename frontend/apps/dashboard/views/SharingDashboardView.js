import m from "mithril";
import Button from "@polyfile/core/ui-kit/button";
import { DashboardShell } from "../components/DashboardShell";
import { SharedFoldersList } from "../services/SharedFoldersList";
import { navigateToFsNode } from "../utils/navigateToFsNode";
import {
  SHARING_DASHBOARD_FOLDERS_URL,
  SHARING_DASHBOARD_LINKS_URL,
} from "../constants/endpoints";

const ROLE_LABELS = {
  viewer: "Viewer",
  editor: "Editor",
  owner: "Owner",
};

const STATUS_LABELS = {
  pending: "Pending",
  accepted: "Accepted",
  declined: "Declined",
  left: "Removed",
  revoked: "Access revoked",
  expired: "Expired",
  unavailable: "No longer available",
};

const TAB_OPTIONS = [
  { value: "links", label: "Links" },
  { value: "folders", label: "Shared folders" },
];

// The single list is filtered; "Shared with me" is the default view.
// The filter mirrors the Links screen: same markup, same classes.
const FILTER_OPTIONS = [
  { value: "incoming", label: "Shared with me" },
  { value: "outgoing", label: "Shared by me" },
];

const formatDate = (value) => {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
};

// Mithril cannot schedule a redraw outside a mounted component (e.g. in tests).
const scheduleRedraw = () => {
  if (typeof window !== "undefined") {
    m.redraw();
  }
};

export const renderTabs = (activeTab) => m(
  ".btn-group",
  TAB_OPTIONS.map(({ value, label }) => m(
    m.route.Link,
    {
      href: value === "links" ? SHARING_DASHBOARD_LINKS_URL : SHARING_DASHBOARD_FOLDERS_URL,
      class: `btn btn-sm ${activeTab === value ? "btn-primary" : "btn-outline-primary"}`,
    },
    label,
  )),
);

const renderFilter = (filter, onchange) => m(".mb-3", [
  m(".btn-group", FILTER_OPTIONS.map((option) =>
    m("button.btn", {
      class: filter === option.value ? "btn-primary" : "btn-outline-primary",
      onclick: () => onchange(option.value),
    }, option.label)
  )),
]);

const renderMeta = (item) => [
  m("span.small.text-muted", ROLE_LABELS[item?.role] || item?.role || "—"),
  m("span.small.text-muted", " • "),
  m("span.small.text-muted", formatDate(item?.created_at) || "—"),
  m("span.badge.text-bg-secondary.ms-2", STATUS_LABELS[item?.status] || item?.status || "—"),
];

const renderUser = (name) => m("span.small.text-muted ms-2", [
  "• ",
  m("span", { title: name }, [
    m("i.fa fa-user me-1[aria-hidden=true]"),
    name || "-",
  ]),
]);

const openSharedFolder = async (item, { useAlias = false } = {}) => {
  // Incoming folders are opened through the recipient's alias: the grant only
  // exposes the owner's target UUID, and a path built from it would resolve in
  // the recipient's own tree (the alias may carry a " (N)" suffix or have been
  // renamed). Outgoing rows are the owner's own nodes, so they open by id.
  const nodeId = useAlias && item?.link_node_id ? item.link_node_id : item?.node_id;
  if (!nodeId) {
    return;
  }
  // Open in the regular /files tree: the alias is navigated by UUID, mirroring
  // the public links list behaviour.
  const opened = await navigateToFsNode({ id: nodeId, type: "directory" });
  if (opened) {
    return;
  }
  // The target vanished (trashed/deleted/revoked meanwhile): drop the stale
  // row from the listing and tell the user instead of failing silently.
  SharedFoldersList.actionError = "This folder is no longer available.";
  await SharedFoldersList.loadSection("grants");
  scheduleRedraw();
};

const renderFolderRow = (item, actions, extraClass = "list-group-item-light") => m(
  "li[role=button].list-group-item list-group-item-action py-2 d-flex align-items-center flex-nowrap",
  { key: item.id || item.node_id, class: extraClass },
  [
    m("span.fsnode-icon me-2 flex-shrink-0", m("i.h5 mb-0 fa", { class: "fa-folder" })),
    m("span.flex-grow-1 text-truncate", { title: item?.node_name || "", style: "min-width: 0;" },
      item?.node_name || item?.node_id || "—"),
    renderUser(item?.owner || item?.recipient_user),
    m(".d-flex align-items-center flex-nowrap gap-1 justify-content-end flex-shrink-0 text-nowrap", [
      renderMeta(item),
      actions,
    ]),
  ],
);

const renderIncomingRows = (service) => {
  const rows = [];

  // Pending offers first, visually separated from the accepted folders.
  (service.sections.offers || []).forEach((item) => {
    rows.push(m(
      "li[role=button].list-group-item list-group-item-action py-2 d-flex align-items-center flex-nowrap",
      { key: `offer-${item.id}`, class: "list-group-item-warning" },
      [
        m("span.fsnode-icon me-2 flex-shrink-0", m("i.h5 mb-0 fa", { class: "fa-folder" })),
        m("span.flex-grow-1 text-truncate", { title: item?.node_name || "", style: "min-width: 0;" },
          item?.node_name || item?.node_id || "—"),
        renderUser(item?.owner),
        m("span.badge.text-bg-warning.ms-2 flex-shrink-0", "Offer"),
        m(".d-flex align-items-center flex-nowrap gap-1 justify-content-end flex-shrink-0 text-nowrap", [
          m("span.small.text-muted", ROLE_LABELS[item?.role] || item?.role || "—"),
          m(Button, {
            type: "button",
            class: "btn-sm btn-primary",
            onclick: () => service.act(item.id, "accept"),
          }, "Accept"),
          m(Button, {
            type: "button",
            class: "btn-sm btn-outline-secondary",
            onclick: () => service.act(item.id, "decline"),
          }, "Decline"),
        ]),
      ],
    ));
  });

  (service.sections.grants || []).forEach((item) => {
    rows.push(renderFolderRow(item, m(Button, {
      type: "button",
      class: "btn-sm btn-outline-primary",
      onclick: () => openSharedFolder(item, { useAlias: true }),
    }, "Open")));
  });

  return rows;
};

const renderOutgoingRows = (service) => (service.sections.outgoing || []).map((item) => renderFolderRow(
  item,
  m(".d-flex.flex-nowrap.gap-1", [
    item?.status === "pending" && m(Button, {
      type: "button",
      class: "btn-sm btn-outline-secondary",
      onclick: () => service.cancelOffer(item),
    }, "Cancel"),
    item?.status === "left" && m(Button, {
      type: "button",
      class: "btn-sm btn-outline-primary",
      title: "Send the sharing offer to this user again",
      onclick: () => service.resend(item),
    }, "Re-send"),
  ]),
));

const INCOMING_SECTIONS = ["offers", "grants"];

const isSectionLoading = (service, filter) => (filter === "outgoing"
  ? service.isLoading.outgoing
  : INCOMING_SECTIONS.some((section) => service.isLoading[section]));

const hasSectionError = (service, filter) => (filter === "outgoing"
  ? service.errors.outgoing
  : INCOMING_SECTIONS.some((section) => service.errors[section]));

export const SharingDashboardFoldersView = {
  oninit(vnode) {
    vnode.state.filter = "incoming";
    vnode.state.service = SharedFoldersList;
    SharedFoldersList.loadAll().then(() => scheduleRedraw());
  },

  view(vnode) {
    const { filter } = vnode.state;
    const { service } = vnode.state;

    const rows = filter === "outgoing" ? renderOutgoingRows(service) : renderIncomingRows(service);
    const loading = isSectionLoading(service, filter);
    const failed = hasSectionError(service, filter);

    return m(DashboardShell, [
      m(".container-fluid p-3 p-md-4", [
        m(".d-flex justify-content-between align-items-center mb-3", [
          m("h4.mb-0", "Shared folders"),
        ]),
        m(".mb-3", renderTabs("folders")),
        renderFilter(filter, (value) => {
          vnode.state.filter = value;
        }),
        loading && m("ul.list-group", m("li.list-group-item", "Loading...")),
        !loading && failed && m(".alert.alert-danger", "Failed to load shared folders."),
        !loading && !failed && service.actionError && m(
          ".alert.alert-warning", service.actionError,
        ),
        !loading && !failed && m("ul.list-group user-select-none", rows.length > 0
          ? rows
          : [m("li.list-group-item text-center text-muted",
            filter === "outgoing"
              ? "You have not shared any folders yet."
              : "Nothing shared with you yet.")]),
      ]),
    ]);
  },
};
