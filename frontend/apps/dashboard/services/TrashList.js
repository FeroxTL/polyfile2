import m from "mithril";

import {
  API_V1_TRASH,
  API_V1_TRASH_EMPTY,
  API_V1_TRASH_ENTRY,
  API_V1_TRASH_RESTORE,
} from "../constants/endpoints";
import { apiRequest } from "@polyfile/core/services/apiRequest";
import { FsNodeList } from "@polyfile/core/services/FsNodeList";
import { TrashFsNode } from "../models/TrashFsNode";
import { FavoriteList } from "./FavoriteList";
import { refreshQuotaIfLoaded } from "./Quota";

/**
 * State and actions for the trash view.
 *
 * Entries are the objects the user actually deleted (trash roots). Nested
 * files of a trashed directory are not listed and cannot be inspected.
 *
 * The trash endpoint answers every entry at once, without pagination or sort
 * params, so only ``load()`` is overridden; selection, ranges and the keyboard
 * cursor come from ``FsNodeList``.
 */
export class TrashListService extends FsNodeList {
  constructor() {
    super(TrashFsNode);
    // The endpoint returns every entry at once, without sort params.
    this.serverSideSort = false;
  }

  load(url = API_V1_TRASH, params = {}) {
    if (this.xhr !== null) {
      this.xhr.abort();
    }

    const generation = ++this.generation;
    this.url = url;
    this.params = { ...params };
    this.resetPagination();

    return apiRequest(url, {
      method: "GET",
      config: (xhr) => { this.xhr = xhr; },
    })
    .then((data) => {
      if (generation !== this.generation) {
        return;
      }
      this.error = null;
      this.elements = (data?.entries || []).map((entry) => new TrashFsNode(entry));
      this.clearSelection();
    })
    .catch((error) => {
      if (generation === this.generation) {
        this.error = error;
      }
    })
    .finally(() => {
      if (generation === this.generation) {
        this.xhr = null;
      }
    });
  }

  /** Restore one entry; returns the backend response (node/notices). */
  restore(entryId, onConflict = "fail") {
    return apiRequest(m.buildPathname(API_V1_TRASH_RESTORE, { id: entryId }), {
      method: "POST",
      body: { on_conflict: onConflict },
    }).then((data) => {
      this.elements = this.elements.filter((entry) => entry.id !== entryId);
      // Restoring brings the node back into the quota counters and favourites.
      refreshQuotaIfLoaded();
      FavoriteList.refreshIfLoaded()?.catch(() => null);
      return data;
    });
  }

  /** Permanently delete one entry from the trash. */
  deletePermanent(entryId) {
    return apiRequest(m.buildPathname(API_V1_TRASH_ENTRY, { id: entryId }), {
      method: "DELETE",
    }).then((data) => {
      this.elements = this.elements.filter((entry) => entry.id !== entryId);
      // Purging frees quota only after the deletion worker removes the rows,
      // so an immediate refresh would show stale numbers. Rely on the periodic
      // auto-refresh or the next user interaction instead.
      FavoriteList.refreshIfLoaded()?.catch(() => null);
      return data;
    });
  }

  /** Purge every entry in the trash. */
  empty() {
    return apiRequest(API_V1_TRASH_EMPTY, { method: "POST" }).then((data) => {
      this.elements = [];
      this.clearSelection();
      // Quota counters update asynchronously; see deletePermanent above.
      FavoriteList.refreshIfLoaded()?.catch(() => null);
      return data;
    });
  }
}

export const TrashList = new TrashListService();
