import m from "mithril";
import { apiRequest } from "@polyfile/core/services/apiRequest";
import { SettingsShell } from "../components/SettingsShell";
import { getApiErrorDetail } from "../modals/Errors";
import {
  API_V1_ME_BLOCK,
  API_V1_ME_BLOCKS,
  API_V1_ME_PRIVACY,
} from "../constants/endpoints";

export const SecuritySettingsDashboardView = {
  oninit(vnode) {
    vnode.state.settings = null;
    vnode.state.blocks = [];
    vnode.state.username = "";
    vnode.state.isSettingsLoading = true;
    vnode.state.isSettingsSaving = false;
    vnode.state.isBlocksLoading = true;
    vnode.state.isBlockSaving = false;
    vnode.state.unblockingId = null;
    vnode.state.settingsError = null;
    vnode.state.blocksError = null;
    vnode.state.blockActionError = null;

    this.loadSettings(vnode);
    this.loadBlocks(vnode);
  },

  async loadSettings(vnode) {
    const { state } = vnode;
    state.isSettingsLoading = true;
    state.settingsError = null;
    try {
      state.settings = await apiRequest(API_V1_ME_PRIVACY, { method: "GET" });
    } catch {
      state.settingsError = "Failed to load settings.";
    } finally {
      state.isSettingsLoading = false;
      m.redraw();
    }
  },

  async saveSettings(vnode, whoCanShare) {
    const { state } = vnode;
    if (state.isSettingsSaving || whoCanShare === state.settings?.who_can_share) {
      return;
    }

    state.isSettingsSaving = true;
    state.settingsError = null;
    try {
      state.settings = await apiRequest(API_V1_ME_PRIVACY, {
        method: "PATCH",
        body: { who_can_share: whoCanShare },
      });
    } catch (error) {
      state.settingsError = getApiErrorDetail(error);
    } finally {
      state.isSettingsSaving = false;
      m.redraw();
    }
  },

  async loadBlocks(vnode) {
    const { state } = vnode;
    state.isBlocksLoading = true;
    state.blocksError = null;
    try {
      const data = await apiRequest(API_V1_ME_BLOCKS, { method: "GET" });
      state.blocks = Array.isArray(data?.items) ? data.items : [];
    } catch {
      state.blocks = [];
      state.blocksError = "Failed to load blocked users.";
    } finally {
      state.isBlocksLoading = false;
      m.redraw();
    }
  },

  async blockUser(vnode, event) {
    event.preventDefault();
    const { state } = vnode;
    const username = state.username.trim();
    if (!username) {
      state.blockActionError = "Username is required.";
      return;
    }

    state.isBlockSaving = true;
    state.blockActionError = null;
    try {
      const block = await apiRequest(API_V1_ME_BLOCKS, {
        method: "POST",
        body: { username },
      });
      if (!state.blocks.some((item) => item.id === block.id)) {
        state.blocks = [block, ...state.blocks];
      }
      state.username = "";
    } catch (error) {
      state.blockActionError = getApiErrorDetail(error);
    } finally {
      state.isBlockSaving = false;
      m.redraw();
    }
  },

  async unblockUser(vnode, block) {
    const { state } = vnode;
    state.unblockingId = block.id;
    state.blockActionError = null;
    try {
      await apiRequest(m.buildPathname(API_V1_ME_BLOCK, { id: block.id }), {
        method: "DELETE",
      });
      state.blocks = state.blocks.filter((item) => item.id !== block.id);
    } catch (error) {
      state.blockActionError = getApiErrorDetail(error);
    } finally {
      state.unblockingId = null;
      m.redraw();
    }
  },

  renderSharingOption(vnode, value, label, description) {
    const { state } = vnode;
    const id = `who-can-share-${value}`;
    return m(".form-check.mb-2", [
      m("input.form-check-input", {
        type: "radio",
        name: "who-can-share",
        id,
        value,
        checked: state.settings?.who_can_share === value,
        disabled: state.isSettingsSaving,
        onchange: () => this.saveSettings(vnode, value),
      }),
      m("label.form-check-label", { for: id }, [
        m("div", label),
        m(".small.text-muted", description),
      ]),
    ]);
  },

  view(vnode) {
    const { state } = vnode;

    return m(SettingsShell, { activeId: "security" }, [
      m(".container-fluid.p-3.p-md-4", [
        // Short label: the section name also shows in the mobile top bar.
        m("h4.mb-1", "Security"),
        m(".col-xl-8.p-0", [
          m(".card.mb-4", m(".card-body", [
            m("h5.card-title", "Who can share with me"),
            m("p.text-muted", "Choose whether other users can send you folder sharing requests."),
            state.isSettingsLoading && m("p.text-muted.mb-0", "Loading..."),
            state.settingsError && m(".alert.alert-danger", { role: "alert" }, state.settingsError),
            !state.isSettingsLoading && state.settings && m("div", [
              this.renderSharingOption(
                vnode,
                "everyone",
                "Everyone",
                "Any registered user can send you a sharing request.",
              ),
              this.renderSharingOption(
                vnode,
                "nobody",
                "Nobody",
                "New sharing requests from other users are not allowed.",
              ),
              state.isSettingsSaving && m(".small.text-muted", "Saving..."),
            ]),
          ])),
          m(".card", m(".card-body", [
            m("h5.card-title", "Blocked users"),
            m("p.text-muted", "Add a registered user by their exact username."),
            m("form.mb-3", {
              onsubmit: (event) => this.blockUser(vnode, event),
            }, [
              m("label.form-label", { for: "blocked-username" }, "Username"),
              m(".input-group", [
                m("input.form-control", {
                  id: "blocked-username",
                  name: "username",
                  placeholder: "Exact username",
                  autocomplete: "off",
                  maxlength: 150,
                  required: true,
                  value: state.username,
                  disabled: state.isBlockSaving,
                  oninput: (event) => {
                    state.username = event.target.value;
                  },
                }),
                m("button.btn.btn-outline-primary", {
                  type: "submit",
                  disabled: state.isBlockSaving,
                }, state.isBlockSaving ? "Blocking..." : "Block"),
              ]),
            ]),
            state.blockActionError
              && m(".alert.alert-danger", { role: "alert" }, state.blockActionError),
            state.isBlocksLoading && m("p.text-muted.mb-0", "Loading..."),
            state.blocksError && m(".alert.alert-danger", { role: "alert" }, state.blocksError),
            !state.isBlocksLoading && !state.blocksError && state.blocks.length === 0
              && m("p.text-muted.mb-0", "You have not blocked anyone"),
            !state.isBlocksLoading && !state.blocksError && state.blocks.length > 0
              && m("ul.list-group.list-group-flush", state.blocks.map((block) => m(
                "li.list-group-item.d-flex.justify-content-between.align-items-center.px-0",
                { key: block.id },
                [
                  m("span.text-truncate.me-3", block.username),
                  m("button.btn.btn-sm.btn-outline-danger", {
                    type: "button",
                    disabled: state.unblockingId !== null,
                    onclick: () => this.unblockUser(vnode, block),
                  }, state.unblockingId === block.id ? "Unblocking..." : "Unblock"),
                ],
              ))),
          ])),
        ]),
      ]),
    ]);
  },
};
