import { scheduleRedraw } from "./scheduleRedraw";
import { message } from "./queueMessages";

export const TERMINAL_STATUSES = new Set(["done", "canceled"]);
export const STATUS_ERROR = "error";
export const PERCENT_MAX = 100;

let jobSequence = 0;

/**
 * Base class of the node queues shown in the shared task monitor.
 *
 * The monitor understands one contract (`jobs`, `status`, `percent`,
 * `progressText`, `getMessage`, `cancelAll`, `retry`, `skip`), so "Copy to" and
 * "Move to" only differ in the request they send, in what they do with a
 * successful response, and in their message catalog (`kind`). Everything else — item-by-item ordering, pausing on
 * the first error, stopping between items, per-item progress — lives here.
 *
 * Subclasses implement {@link NodeQueueManager#runJob}.
 */
export class NodeQueueManager {
  /**
   * @param {Object} options - Queue identity.
   * @param {string} options.jobPrefix - Id prefix of the jobs (`copy-1`).
   * @param {string} options.activeStatus - Status of the job in flight.
   * @param {Array<string>} [options.errorStatuses] - Statuses that pause the queue,
   *   defaults to `"error"`. Uploads add `"conflict"` here.
   * @param {Array<string>} [options.activeStatuses] - Statuses counting as work in
   *   flight, defaults to just `activeStatus`.
   * @param {string} options.kind - Message catalog kind (`"upload"`, `"copy"`, `"move"`),
   *   used by {@link NodeQueueManager#getMessage} to pick user-facing phrases.
   * @param {Function} options.createJob - Builds the job payload of a node.
   */
  constructor({ jobPrefix, activeStatus, kind, createJob, errorStatuses = [STATUS_ERROR],
    activeStatuses = [activeStatus] }) {
    this.jobPrefix = jobPrefix;
    this.activeStatus = activeStatus;
    this.kind = kind;
    this.createJob = createJob;
    this.errorStatuses = new Set(errorStatuses);
    this.activeStatuses = new Set(activeStatuses);
    this.jobs = [];
    this.active = null;
    this.visible = false;
    this.collapsed = false;
    this.stopped = false;
    this.stoppedPercent = 0;
  }

  /**
   * Clear all state. Intended for tests and for a fresh document load.
   *
   * @returns {void}
   */
  reset() {
    this.jobs = [];
    this.active = null;
    this.visible = false;
    this.collapsed = false;
    this.stopped = false;
    this.stoppedPercent = 0;
  }

  get hasActiveWork() {
    return this.jobs.some((job) => (
      job.status === "queued" || this.activeStatuses.has(job.status)
    ));
  }

  get hasPendingWork() {
    return this.jobs.some((job) => !TERMINAL_STATUSES.has(job.status));
  }

  get activeCount() {
    return this.jobs.filter((job) => !TERMINAL_STATUSES.has(job.status)).length;
  }

  get firstError() {
    return this.jobs.find((job) => this.errorStatuses.has(job.status)) || null;
  }

  get isFinished() {
    return !this.hasPendingWork;
  }

  /**
   * Jobs that still count towards the overall progress.
   *
   * @returns {Object[]} All jobs except the canceled ones.
   */
  get progressJobs() {
    return this.jobs.filter((job) => job.status !== "canceled");
  }

  get completedCount() {
    return this.progressJobs.filter((job) => job.status === "done").length;
  }

  get totalCount() {
    return this.progressJobs.length;
  }

  /**
   * One-based position of the item being processed right now.
   *
   * @returns {number} Current item number, `totalCount` once finished.
   */
  get currentIndex() {
    const total = this.totalCount;
    if (total === 0) {
      return 0;
    }
    return this.isFinished ? total : Math.min(total, this.completedCount + 1);
  }

  get status() {
    if (this.firstError) {
      return "failed";
    }
    if (this.hasActiveWork) {
      return "working";
    }
    if (this.stopped) {
      return "stopped";
    }
    return this.jobs.length > 0 ? "done" : "idle";
  }

  /**
   * Resolve a user-facing message from this queue's catalog
   * (see {@link ./queueMessages}). The monitor renders all of its texts through
   * this method, so no operation-dependent word ever lives in the view.
   *
   * @param {string} key - Message key, e.g. `"working"` or `"error_network"`.
   * @param {Object} [params] - Placeholder values for interpolated keys
   *   (`{ name }`, `{ size, limit }`). Ignored for plain string messages.
   * @returns {string|function(Object): string} Resolved phrase, or a function
   *   taking the params object when the key needs placeholders at render time.
   */
  getMessage(key, params) {
    return message(this.kind, key, params);
  }

  /**
   * Header line, counted by items rather than bytes.
   *
   * @returns {string} e.g. `40% · item 3 of 5 items`.
   */
  get progressText() {
    return `${this.percent}% · item ${this.currentIndex} of ${this.totalCount} items`;
  }

  /**
   * Overall item progress of the queue.
   *
   * @returns {number} Percentage from 0 to 100.
   */
  get percent() {
    if (this.status === "stopped") {
      return this.stoppedPercent;
    }
    const total = this.totalCount;
    if (total === 0) {
      return this.jobs.length > 0 ? PERCENT_MAX : 0;
    }
    return Math.min(
      PERCENT_MAX,
      Math.round((this.completedCount / total) * PERCENT_MAX),
    );
  }

  /**
   * Reset queue state for a new batch: replace a finished queue, extend a
   * paused one. Shared by {@link NodeQueueManager#enqueue} and subclass intake
   * methods that do not go through it (file uploads).
   */
  beginBatch() {
    // A finished queue is replaced, a paused one is extended.
    if (this.jobs.every((job) => TERMINAL_STATUSES.has(job.status))) {
      this.jobs = [];
    }

    this.stopped = false;
    this.stoppedPercent = 0;
    this.visible = true;
    this.collapsed = false;
  }

  /**
   * Queue a selection for one destination and make the monitor visible.
   *
   * Duplicate ids are dropped: a node is queued once even if the caller passes
   * it twice.
   *
   * @param {Object[]} nodes - Selected dashboard nodes.
   * @param {string|null} parentId - Destination directory; null = own root.
   * @returns {void}
   */
  enqueue(nodes, parentId = null) {
    const seen = new Set();
    const unique = (nodes || []).filter((node) => {
      if (!node?.id || seen.has(node.id)) {
        return false;
      }
      seen.add(node.id);
      return true;
    });
    if (unique.length === 0) {
      return;
    }

    this.beginBatch();

    unique.forEach((node) => {
      jobSequence += 1;
      this.jobs.push({
        id: `${this.jobPrefix}-${jobSequence}`,
        nodeId: node.id,
        node,
        name: node.name || "item",
        // Queued node work reports items, not bytes: the monitor hides size.
        size: null,
        parentId,
        status: "queued",
        error: null,
        ...this.createJob(node, parentId),
      });
    });

    scheduleRedraw();
    this.startNext();
  }

  /**
   * Assign the next sequential job id (`copy-7`) for subclass intake methods
   * that build jobs outside {@link NodeQueueManager#enqueue}. Both queues share
   * this counter, so ids never diverge between mechanisms.
   *
   * @returns {string} Fresh job id with this queue's prefix.
   */
  nextJobId() {
    jobSequence += 1;
    return `${this.jobPrefix}-${jobSequence}`;
  }

  /**
   * Start the next queued item unless the queue is paused or stopped.
   *
   * @returns {void}
   */
  startNext() {
    if (this.active || this.stopped || this.firstError) {
      scheduleRedraw();
      return;
    }
    const job = this.jobs.find((item) => item.status === "queued");
    if (!job) {
      this.active = null;
      scheduleRedraw();
      return;
    }
    this.active = job;
    this.runJob(job);
  }

  /**
   * Mark a job as running. Subclasses call this first in `runJob`.
   *
   * @param {Object} job - Job about to start.
   * @returns {void}
   */
  markRunning(job) {
    job.status = this.activeStatus;
    job.error = null;
    scheduleRedraw();
  }

  /**
   * Finish a job, then continue the queue.
   *
   * @param {Object} job - Finished job.
   * @param {Error|null} error - Failure, or null on success.
   * @returns {void}
   */
  finishJob(job, error = null) {
    if (error) {
      job.error = error;
      job.status = STATUS_ERROR;
    } else {
      job.status = "done";
    }
    this.active = null;
    scheduleRedraw();
    this.startNext();
  }

  /**
   * Perform the actual work of one job. Implemented by subclasses.
   *
   * @param {Object} job - Queued job.
   * @returns {Promise<void>}
   * @abstract
   */
  // eslint-disable-next-line class-methods-use-this, no-unused-vars
  runJob(job) {
    throw new Error("runJob must be implemented by a subclass");
  }

  /**
   * Put a failed item back at the front of the queue.
   *
   * @param {Object} job - Failed job.
   * @returns {void}
   */
  retry(job) {
    if (!job || job.status !== STATUS_ERROR || !job.error?.retryable) {
      return;
    }
    job.status = "queued";
    job.error = null;
    // Retrying is an explicit "continue": lift a previous stop.
    this.stopped = false;
    scheduleRedraw();
    this.startNext();
  }

  /**
   * Drop a failed item and continue with the queue.
   *
   * @param {Object} job - Job to drop.
   * @returns {void}
   */
  skip(job) {
    if (!job) {
      return;
    }
    const index = this.jobs.indexOf(job);
    if (index >= 0) {
      this.jobs.splice(index, 1);
    }
    if (this.active === job) {
      this.active = null;
    }
    scheduleRedraw();
    this.startNext();
  }

  /**
   * Stop after the item in flight; queued items are canceled.
   *
   * The HTTP request is not aborted: the server finishes (and commits) the
   * work it already started, so the queue only avoids starting new items.
   *
   * @returns {void}
   */
  cancelAll() {
    if (!this.hasPendingWork) {
      return;
    }
    this.stoppedPercent = this.percent;
    this.stopped = true;
    this.jobs.forEach((job) => {
      if (job.status === "queued") {
        job.status = "canceled";
      }
    });
    scheduleRedraw();
  }

  toggle() {
    this.collapsed = !this.collapsed;
    scheduleRedraw();
  }

  close() {
    this.visible = false;
    if (this.isFinished) {
      this.jobs = [];
      this.stopped = false;
      this.stoppedPercent = 0;
    }
    scheduleRedraw();
  }
}
