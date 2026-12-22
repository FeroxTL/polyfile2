import m from "mithril";
import { apiRequest } from "@polyfile/core/services/apiRequest";

import { API_V1_FSNODE_BY_ID, API_V1_FSNODE_TOUCH } from "../constants/endpoints";
import { DashboardFsNode } from "../models/DashboardFsNode";
import { formatBytes } from "@polyfile/core/utils/format";
import { DashboardFsNodeList } from "./DashboardFsNodeList";
import { NodeQueueManager, PERCENT_MAX, STATUS_ERROR, TERMINAL_STATUSES } from "./NodeQueueManager";
import { Quota, isQuotaError, refreshQuotaIfLoaded } from "./Quota";
import { scheduleRedraw } from "./scheduleRedraw";

const STATUS_CONFLICT = "conflict";
const HTTP_PAYLOAD_TOO_LARGE = 413;

// The m.request JSON-encodes string bodies; the identity serializer keeps FormData intact.
const serializeBody = (value) => value;

/**
 * Insert or replace an uploaded node in the currently displayed directory.
 *
 * @param {Object} job - Upload job owning the node.
 * @param {Object} data - FsNode payload returned by touch or upload.
 * @returns {DashboardFsNode} Node attached to the job.
 */
const upsertNode = (job, data) => {
  const list = DashboardFsNodeList;
  const sameParent = (list.current?.id ?? null) === job.parentId;
  const existing = sameParent
    ? list.elements.find((item) => item.id === data.id)
    : null;

  // A replacement reuses the existing FsNode.
  // The touch payload has no share field, so keep the existing node data.
  const node = new DashboardFsNode({
    ...(existing ? { share: existing.share } : {}),
    ...data,
    upload_status: "uploading",
  });

  if (sameParent) {
    if (existing) {
      list.elements[list.elements.indexOf(existing)] = node;
    } else {
      list.addFsNode(node);
    }
    list.selectFsNode(node);
  }

  return node;
};

const removeNodeFromList = (node) => {
  const index = DashboardFsNodeList.elements.indexOf(node);
  if (index >= 0) {
    DashboardFsNodeList.elements.splice(index, 1);
  }
};

/**
 * Remove a locally hidden node on the server.
 *
 * @param {DashboardFsNode} node - Node to delete.
 * @returns {Promise<void>}
 */
const deleteNode = async (node) => {
  removeNodeFromList(node);
  if (!node?.id) {
    return;
  }

  try {
    // Placeholder nodes of cancelled uploads must not pollute the Trash.
    await apiRequest(m.buildPathname(API_V1_FSNODE_BY_ID, { id: node.id }), {
      method: "DELETE",
      params: { permanent: "true" },
    });
    // Removing a node frees quota; reload the payload the widget displays.
    refreshQuotaIfLoaded();
  } catch {
    // The node is already hidden locally.
    // A failed cleanup is not actionable in the queue UI.
  }
};

/**
 * Client-side per-file size precheck against the cached quota.
 *
 * The backend check is authoritative; this only spares the user from pushing
 * gigabytes that would be rejected after the upload. It runs when the quota
 * payload is cached and quotas are enabled, and is skipped otherwise.
 *
 * @param {File} file - File selected by the user.
 * @returns {Object|null} Flat upload error, or null when the file may proceed.
 */
const precheckFileSize = (file) => {
  const limit = Quota.data?.enabled ? Quota.maxFileSize : null;
  const size = Number(file?.size) || 0;
  if (limit === null || size <= limit) {
    return null;
  }

  return {
    code: HTTP_PAYLOAD_TOO_LARGE,
    errorId: "FileTooLarge",
    detail: `"${file.name}" is ${formatBytes(size)}, above the ${formatBytes(limit)} per-file limit.`,
    existingNodeId: null,
    existingType: null,
    retryable: false,
    isConflict: false,
  };
};

/**
 * Center of the upload pipeline.
 *
 * Files are uploaded one at a time. The queue pauses on the first unresolved
 * error so the modal can show exactly one actionable message.
 */
export class UploadManagerService extends NodeQueueManager {
  constructor() {
    super({
      jobPrefix: "upload",
      // Session creation ("creating") sits between queued and uploading.
      activeStatuses: ["queued", "creating", "uploading"],
      errorStatuses: [STATUS_CONFLICT, STATUS_ERROR],
      kind: "upload",
      createJob: () => ({}),
    });
  }

  /**
   * Bytes uploaded across the whole queue, including finished files.
   *
   * @returns {number} Uploaded bytes.
   */
  get uploadedSize() {
    return this.progressJobs.reduce(
      (sum, job) => sum + (job.status === "done"
        ? job.size
        : Math.min(job.loaded || 0, job.size)),
      0,
    );
  }

  /**
   * Total size of every file in the current batch.
   *
   * @returns {number} Total bytes.
   */
  get totalSize() {
    return this.progressJobs.reduce((sum, job) => sum + job.size, 0);
  }

  /**
   * Overall byte progress of the whole queue, not of the active file.
   *
   * @returns {number} Percentage from 0 to 100.
   */
  get percent() {
    if (this.status === "stopped") {
      return this.stoppedPercent;
    }

    const jobs = this.progressJobs;
    if (jobs.length === 0) {
      return 0;
    }

    const total = this.totalSize;
    if (total === 0) {
      return jobs.every((job) => job.status === "done") ? PERCENT_MAX : 0;
    }

    return Math.min(
      PERCENT_MAX,
      Math.round((this.uploadedSize / total) * PERCENT_MAX),
    );
  }

  /**
   * Add files to the queue and make sure the panel is visible.
   *
   * @param {File[]|FileList} files - Files selected by the user.
   * @param {string|null} parentId - Target directory captured at selection time.
   * @returns {void}
   */
  enqueueFiles(files, parentId = null) {
    const selected = Array.from(files || []).filter(Boolean);
    if (selected.length === 0) {
      return;
    }

    this.beginBatch();

    selected.forEach((file) => {
      // Oversized files fail before the first request; the queue pauses on
      // them so the user sees a single actionable message.
      const precheck = precheckFileSize(file);
      this.jobs.push({
        id: this.nextJobId(),
        file,
        name: file.name || "file",
        size: Number(file.size) || 0,
        parentId,
        loaded: 0,
        status: precheck ? STATUS_ERROR : "queued",
        error: precheck,
        node: null,
        uploadUrl: null,
        xhr: null,
        replace: false,
        createdNode: false,
      });
    });

    scheduleRedraw();
    this.startNext();
  }

  async runJob(job) {
    try {
      if (job.status === "canceled") {
        return;
      }

      if (!job.uploadUrl) {
        const created = await this.createUploadSession(job);
        if (!created || job.status === "canceled") {
          return;
        }
      }

      await this.uploadContent(job);
    } catch (error) {
      this.handleJobError(job, error);
    }
  }

  // The queue is a singleton; this step only mutates the passed job.
  // eslint-disable-next-line class-methods-use-this
  async createUploadSession(job) {
    job.status = "creating";
    job.error = null;

    const body = {
      parent_id: job.parentId,
      name: job.name,
    };
    if (job.replace) {
      body.replace = true;
    }

    const data = await apiRequest(API_V1_FSNODE_TOUCH, {
      method: "POST",
      body,
      config: (xhr) => {
        job.xhr = xhr;
        return xhr;
      },
    });

    // The request has completed; clear the abort handle without racing cancelAll.
    // eslint-disable-next-line require-atomic-updates
    job.xhr = null;
    if (job.status === "canceled") {
      return false;
    }

    const replacedNode = Boolean(job.replace);
    job.replace = false;
    job.uploadUrl = data.upload_url;
    job.createdNode = !replacedNode;
    job.node = upsertNode(job, data);
    return true;
  }

  async uploadContent(job) {
    job.status = "uploading";
    job.loaded = 0;
    if (job.node) {
      job.node.upload_status = "uploading";
    }

    const data = await apiRequest(job.uploadUrl, {
      method: "POST",
      body: job.file,
      serialize: serializeBody,
      config: (xhr) => {
        job.xhr = xhr;
        if (xhr?.upload) {
          xhr.upload.onprogress = (event) => {
            if (job.status !== "uploading") {
              return;
            }
            job.loaded = Number(event.loaded) || 0;
            scheduleRedraw();
          };
        }
        return xhr;
      },
    });

    // The request has completed; clear the abort handle without racing cancelAll.
    // eslint-disable-next-line require-atomic-updates
    job.xhr = null;
    if (job.status === "canceled") {
      return;
    }

    Object.assign(job.node, data);
    job.node.upload_status = "done";
    job.loaded = job.size;
    job.status = "done";
    job.uploadUrl = null;
    this.active = null;
    refreshQuotaIfLoaded();
    scheduleRedraw();
    this.startNext();
  }

  handleJobError(job, error) {
    job.xhr = null;
    if (job.status === "canceled") {
      return;
    }

    // Errors from the request path arrive normalized by apiRequest.
    job.error = error;
    job.status = job.error?.isConflict ? STATUS_CONFLICT : STATUS_ERROR;
    if (job.node) {
      job.node.upload_status = "error";
    }
    // 413/429/507 reflect the current quota counters; reload the payload so
    // the widget shows up-to-date numbers. Force a fetch even if the user has
    // never opened the quota UI, because the error itself makes the data relevant.
    if (isQuotaError(job.error)) {
      Quota.refresh();
    }
    this.active = null;
    scheduleRedraw();
  }

  /**
   * Retry a conflicting file with `replace: true`.
   *
   * @param {Object} job - Job in the conflict state.
   * @returns {void}
   */
  replace(job) {
    if (
      !job
      || job.status !== STATUS_CONFLICT
      || job.error?.existingType === "directory"
    ) {
      return;
    }

    job.replace = true;
    job.status = "queued";
    job.error = null;
    job.uploadUrl = null;
    job.loaded = 0;
    scheduleRedraw();
    this.startNext();
  }

  /**
   * Retry a conflicting file under a new name instead of replacing it.
   *
   * @param {Object} job - Job in the conflict state.
   * @param {string} name - Leaf name to upload as.
   * @returns {void}
   */
  renameTo(job, name) {
    if (
      !job
      || job.status !== STATUS_CONFLICT
      || job.error?.existingType === "directory"
      || !name
    ) {
      return;
    }

    // A fresh name is a fresh node, so the replace flag must not carry over.
    job.name = name;
    job.replace = false;
    job.status = "queued";
    job.error = null;
    job.uploadUrl = null;
    job.loaded = 0;
    scheduleRedraw();
    this.startNext();
  }

  /**
   * Drop a failed file and continue with the queue.
   *
   * @param {Object} job - Job to drop.
   * @returns {Promise<void>}
   */
  async skip(job) {
    if (!job) {
      return;
    }

    // Placeholder nodes of failed files must not linger in the listing or Trash.
    if (job.createdNode && job.node) {
      await deleteNode(job.node);
    } else if (job.node) {
      job.node.upload_status = "done";
    }

    super.skip(job);
  }

  /**
   * Abort every pending upload and delete placeholder nodes created by it.
   *
   * Unlike copy/move jobs an in-flight upload owns its XHR handle, so stopping
   * also aborts the active transfer; queued items are canceled as in
   * {@link NodeQueueManager#cancelAll}.
   *
   * @returns {void}
   */
  cancelAll() {
    if (!this.hasPendingWork) {
      return;
    }

    this.stoppedPercent = this.percent;
    this.stopped = true;
    const nodesToDelete = [];

    this.jobs.forEach((job) => {
      if (TERMINAL_STATUSES.has(job.status)) {
        return;
      }

      if (job.xhr) {
        job.xhr.abort();
        job.xhr = null;
      }
      job.status = "canceled";
      job.error = null;

      if (job.node) {
        if (job.createdNode) {
          nodesToDelete.push(job.node);
        } else {
          job.node.upload_status = "done";
        }
      }
    });

    this.active = null;
    nodesToDelete.forEach((node) => {
      deleteNode(node);
    });
    scheduleRedraw();
  }
}

export const UploadManager = new UploadManagerService();

/**
 * Ask the browser to confirm leaving the page while uploads are pending.
 *
 * Browsers show their own generic dialog and ignore custom messages.
 * Only the fact that the event was canceled matters, not the returned text.
 *
 * @param {BeforeUnloadEvent} event - Native beforeunload event.
 * @returns {void}
 */
export const handleBeforeUnload = (event) => {
  if (!UploadManager.hasPendingWork) {
    return;
  }

  event.preventDefault();
  // Legacy browsers show the confirmation only for a non-empty value.
  event.returnValue = "";
};

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", handleBeforeUnload);
}

