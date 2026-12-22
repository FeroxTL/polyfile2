import { DashboardFsNodeList } from "./DashboardFsNodeList";
import { NodeQueueManager } from "./NodeQueueManager";
import { Quota, isQuotaError, refreshQuotaIfLoaded } from "./Quota";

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
      if (isQuotaError(error)) {
        Quota.refresh();
      }
      this.finishJob(job, error);
    }
  }

}

export const MoveManager = new MoveManagerService();