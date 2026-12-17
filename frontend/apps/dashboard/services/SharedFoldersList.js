import m from "mithril";
import { apiRequest } from "@polyfile/core/services/apiRequest";

import {
  API_V1_ACCESS_GRANTS,
  API_V1_ACCESS_GRANT_ACTION,
} from "../constants/endpoints";
import { NodeAccessService } from "./NodeAccessService";

const SECTION_STATUSES = {
  offers: "pending",
  grants: "accepted",
};

const RELOAD_AFTER_ACTION = {
  accept: ["offers", "grants"],
  decline: ["offers", "outgoing"],
  leave: ["grants"],
};

/**
 * Loads and mutates the sharing dashboard sections.
 *
 * Sections map onto the unified `/api/v1/access-grants/` endpoint: offers
 * (pending), grants (accepted) and outgoing (everything shared by me).
 */
export class SharedFoldersListService {
  constructor() {
    this.sections = {
      offers: [],
      grants: [],
      outgoing: [],
    };
    this.isLoading = {
      offers: false,
      grants: false,
      outgoing: false,
    };
    this.errors = {
      offers: null,
      grants: null,
      outgoing: null,
    };
    this.actionError = null;
  }

  loadSection(section) {
    this.isLoading[section] = true;
    this.errors[section] = null;

    const params = section === "outgoing"
      ? { direction: "outgoing" }
      : { direction: "incoming", status: SECTION_STATUSES[section] };

    return apiRequest(API_V1_ACCESS_GRANTS, {
      method: "GET",
      params,
    })
      .then((data) => {
        this.sections[section] = Array.isArray(data?.items) ? data.items : [];
      })
      .catch((error) => {
        this.errors[section] = error;
        this.sections[section] = [];
      })
      .finally(() => {
        this.isLoading[section] = false;
      });
  }

  /**
   * Reload every section; used when the view is entered.
   *
   * @returns {Promise<unknown[]>} Settles when all requests are done.
   */
  loadAll() {
    this.actionError = null;
    return Promise.allSettled(
      ["offers", "grants", "outgoing"].map((section) => this.loadSection(section)),
    );
  }

  /**
   * Run a recipient action (accept/decline/leave) on one grant.
   *
   * @param {string|number} grantId - Grant UUID.
   * @param {"accept"|"decline"|"leave"} action - Server-side action name.
   * @returns {Promise<Object>} Updated grant payload.
   */
  act(grantId, action) {
    return apiRequest(m.buildPathname(API_V1_ACCESS_GRANT_ACTION, {
      id: grantId,
      action,
    }), {
      method: "POST",
    }).then((data) => {
      const sections = RELOAD_AFTER_ACTION[action] || [];
      return Promise.allSettled(sections.map((section) => this.loadSection(section)))
        .then(() => data);
    }).catch((error) => {
      this.actionError = error?.response?.detail || error.message;
      throw error;
    });
  }

  /**
   * Re-send an offer to a recipient who removed the shared folder.
   *
   * The existing grant returns to `pending`; on accept the recipient's alias
   * is materialized again.
   *
   * @param {Object} grant - Outgoing grant payload with `node_id`/`user_id`.
   * @returns {Promise<Object>} Updated grant payload.
   */
  resend(grant) {
    this.actionError = null;
    return NodeAccessService.create(grant.node_id, {
      userId: grant.user_id,
      role: grant.role,
    }).then((data) => this.loadSection("outgoing").then(() => data))
      .catch((error) => {
        this.actionError = error?.response?.detail || error.message;
        throw error;
      });
  }

  /**
   * Cancel a pending outgoing offer (owner side).
   *
   * @param {Object} grant - Outgoing grant payload with `node_id`.
   * @returns {Promise<void>}
   */
  cancelOffer(grant) {
    return apiRequest(`/api/v1/fs-node/${grant.node_id}/access-grants/${grant.id}/`, {
      method: "DELETE",
    }).then(() => this.loadSection("outgoing"));
  }
}

export const SharedFoldersList = new SharedFoldersListService();
