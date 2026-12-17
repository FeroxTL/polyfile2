import { apiRequest } from "@polyfile/core/services/apiRequest";

import { API_V1_FAVORITES, API_V1_FAVORITES_TOGGLE } from "../constants/endpoints";

const HTTP_NOT_FOUND = 404;

/**
 * State and actions for the user's favourites.
 *
 * The list is loaded once and mutated in place after a toggle. Mutations that
 * happen outside the file manager (trash, restore, permanent delete) call
 * `refreshIfLoaded()` so the sidebar reflects the server state.
 */
export class FavoriteListService {
  constructor() {
    this.items = [];
    this.isLoaded = false;
    this.isLoading = false;
    this.error = null;
  }

  /**
   * Fetch the favourite list.
   *
   * @returns {Promise<Array>} Favourite items.
   */
  load() {
    this.isLoading = true;
    this.error = null;

    return apiRequest(API_V1_FAVORITES, { method: "GET" })
      .then((data) => {
        this.items = Array.isArray(data?.favorites) ? data.favorites : [];
        this.isLoaded = true;
        return this.items;
      })
      .catch((error) => {
        this.error = error;
        throw error;
      })
      .finally(() => {
        this.isLoading = false;
      });
  }

  /**
   * Whether the node is currently favourited.
   *
   * @param {string} nodeId - FsNode UUID.
   * @returns {boolean}
   */
  has(nodeId) {
    return this.items.some((favorite) => favorite.fs_node?.id === nodeId);
  }

  /**
   * Add or remove a node from favourites.
   *
   * A node can disappear between the click and the request (trash/delete), so
   * a 404 removes the stale local entry instead of surfacing an error.
   *
   * @param {{id: string}} node - FsNode to toggle.
   * @returns {Promise<Object|null>} Backend response, or null on failure.
   */
  toggle(node) {
    return apiRequest(API_V1_FAVORITES_TOGGLE, {
      method: "POST",
      body: { node_id: node.id },
    }).then((data) => {
      if (data.favorited) {
        this.items = [
          data.favorite,
          ...this.items.filter((favorite) => favorite.fs_node?.id !== node.id),
        ];
      } else {
        this.items = this.items.filter(
          (favorite) => favorite.fs_node?.id !== node.id,
        );
      }
      return data;
    }).catch((error) => {
      if (error?.code === HTTP_NOT_FOUND) {
        this.items = this.items.filter(
          (favorite) => favorite.fs_node?.id !== node.id,
        );
      }
      return null;
    });
  }

  /**
   * Reload only when the sidebar already has a loaded list.
   *
   * @returns {Promise<Array>|null} Refresh promise, or null when skipped.
   */
  refreshIfLoaded() {
    if (!this.isLoaded) {
      return null;
    }
    return this.load();
  }
}

export const FavoriteList = new FavoriteListService();
