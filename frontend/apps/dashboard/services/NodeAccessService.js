import { apiRequest } from "@polyfile/core/services/apiRequest";

const grantsUrl = (nodeId) => `/api/v1/fs-node/${nodeId}/access-grants/`;
const grantUrl = (nodeId, grantId) => `/api/v1/fs-node/${nodeId}/access-grants/${grantId}/`;

export const NodeAccessService = {
  load(nodeId) {
    if (!nodeId) {
      return Promise.resolve([]);
    }
    return apiRequest(grantsUrl(nodeId), {
      method: "GET",
    }).then((data) => data?.items || []);
  },

  create(nodeId, { username, userId, role = "viewer" }) {
    const body = { role };
    if (typeof username === "string") {
      body.username = username;
    }
    if (typeof userId === "number") {
      body.user_id = userId;
    }
    return apiRequest(grantsUrl(nodeId), {
      method: "POST",
      body,
    });
  },

  /** Change one recipient's role (accepted grants only). */
  updateRole(nodeId, grantId, role) {
    return apiRequest(grantUrl(nodeId, grantId), {
      method: "PATCH",
      body: { role },
    });
  },

  /** Revoke one recipient: an accepted grant is revoked, a pending offer is cancelled. */
  remove(nodeId, grantId) {
    return apiRequest(grantUrl(nodeId, grantId), {
      method: "DELETE",
    });
  },

  /** Revoke sharing for every recipient of the node. */
  revokeAll(nodeId) {
    return apiRequest(grantsUrl(nodeId), {
      method: "DELETE",
    });
  },
};
