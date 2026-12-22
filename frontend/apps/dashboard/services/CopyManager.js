import m from "mithril";
import { apiRequest } from "@polyfile/core/services/apiRequest";

import { API_V1_FSNODE_COPY } from "../constants/endpoints";
import { DashboardFsNode } from "../models/DashboardFsNode";
import { DashboardFsNodeList } from "./DashboardFsNodeList";
import { NodeQueueManager } from "./NodeQueueManager";
import { Quota, isQuotaError, refreshQuotaIfLoaded } from "./Quota";
import { parseRequestError } from "./requestErrors";

/**
 * Center of the "Copy to" pipeline.
 *
 * Nodes are copied one at a time through the single-node copy endpoint, so
 * every job reports its own progress and failure. The destination is captured
 * when the job is queued: navigating elsewhere afterwards does not change where
 * the copies land. The queue pauses on the first unresolved error, exactly like
 * uploads, so the shared monitor can offer Retry/Skip.
 */
export class CopyManagerService extends NodeQueueManager {
  constructor() {
    super({
      jobPrefix: "copy",
      activeStatus: "copying",
      createJob: () => ({}),
      kind: "copy",
    });
  }

  async runJob(job) {
    this.markRunning(job);

    try {
      const data = await apiRequest(
        m.buildPathname(API_V1_FSNODE_COPY, { id: job.nodeId }),
        { method: "POST", body: { parent_id: job.parentId } },
      );
      // A copy into the folder on screen appears immediately.
      if ((DashboardFsNodeList.current?.id ?? null) === job.parentId) {
        DashboardFsNodeList.addFsNode(new DashboardFsNode(data));
      }
      refreshQuotaIfLoaded();
      this.finishJob(job);
    } catch (error) {
      const parsed = parseRequestError(error);
      if (isQuotaError(parsed)) {
        Quota.refresh();
      }
      // Handle conflict specifically
      if (error.status === 409) {
        // This will be handled by the shared monitor UI
        this.finishJob(job, {
          ...parsed,
          isConflict: true
        });
      } else {
        this.finishJob(job, parsed);
      }
    }
  }
}

export const CopyManager = new CopyManagerService();
