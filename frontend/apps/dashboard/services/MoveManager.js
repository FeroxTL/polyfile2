import { DashboardFsNodeList } from "./DashboardFsNodeList";
import { NodeQueueManager } from "./NodeQueueManager";
import { Quota, isQuotaError, refreshQuotaIfLoaded } from "./Quota";
import { parseRequestError } from "./UploadManager";

/**
 * Center of the "Move to" pipeline.
 *
 * Like copies, moved nodes go through the single-node PATCH endpoint one at a
 * time, so a name clash in the destination fails only its own item. Unlike
 * copies there is no automatic rename: the backend rejects the move, and the
 * shared monitor offers Skip (and Retry for network/server failures).
 */
export class MoveManagerService extends NodeQueueManager {
  constructor() {
    super({
      jobPrefix: "move",
      activeStatus: "moving",
      createJob: () => ({}),
      kind: "move",
    });
  }

  async runJob(job) {
    this.markRunning(job);

    try {
      await DashboardFsNodeList.moveFsNode(job.node, job.parentId);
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

export const MoveManager = new MoveManagerService();