import { CopyManager } from "./CopyManager";
import { MoveManager } from "./MoveManager";
import { UploadManager } from "./UploadManager";

const QUEUES = [CopyManager, MoveManager, UploadManager];

/**
 * Collapse queues that no longer need the user's attention.
 *
 * Called when a new modal opens or when the user navigates to another folder,
 * so a finished run stops occupying a docked panel on desktop and the mobile
 * stack. Queues with errors stay expanded: their Retry/Skip actions live inside
 * them, and collapsing would hide the only way out of the pause.
 *
 * @returns {void}
 */
export const collapseFinishedQueues = () => {
  QUEUES.forEach((manager) => {
    if (!manager.visible || manager.collapsed || manager.firstError) {
      return;
    }
    if (manager.isFinished) {
      manager.toggle();
    }
  });
};