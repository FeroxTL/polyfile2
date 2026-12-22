import m from "mithril";
import { tinykeys } from "tinykeys";

import { isModalOpen } from "@polyfile/core/ui-kit/modal";

/**
 * True when the event originates from a typing target.
 *
 * tinykeys already skips form fields, but double-checking keeps the dashboard
 * actions from firing while the user edits a filter field of a future feature.
 */
const isTypingTarget = (event) => {
  const { target } = event;
  return Boolean(target)
    && typeof target.closest === "function"
    && Boolean(target.closest("input,textarea,select,[contenteditable=true]"));
};

/**
 * True when the browser handles Enter natively (buttons and links activate,
 * form fields submit), so the dashboard must not double-activate.
 */
const isActivatableTarget = (target) => (
  Boolean(target)
  && typeof target.closest === "function"
  && Boolean(target.closest("button,a,input,textarea,select,[contenteditable=true]"))
);

/**
 * Build the keymap for the files dashboard.
 *
 * Only installed on the files route; shares and trash views do not subscribe.
 *
 * @param {Object} options - Wired dependencies.
 * @param {FsNodeList} options.list - Listing owning the rows.
 * @param {Function} options.openRemove - Opens the remove dialog,
 *   receiving `permanent` for the pre-checked checkbox.
 * @param {Function} [options.onActivate] - Opens the cursor row (files in the
 *   viewer, directories by route).
 * @param {Function} [options.onNavigateUp] - Navigates to the parent directory.
 * @returns {Object} Keybinding map for tinykeys.
 */
export const createDashboardKeymap = ({ list, openRemove, onActivate, onNavigateUp }) => {
  const guard = (event) => !isModalOpen() && !isTypingTarget(event);

  const moveCursor = (delta, extend) => (event) => {
    if (!guard(event) || list.is_loading) {
      return;
    }
    const node = list.moveCursor(delta);
    if (node === null) {
      return;
    }
    event.preventDefault();
    // Plain arrows move and select; Shift+arrows extend the anchored range.
    list.selectFsNode(node, extend ? { range: true } : {});
    m.redraw();
  };

  const activate = (event) => {
    if (!guard(event) || list.is_loading || typeof onActivate !== "function") {
      return;
    }
    const node = list.cursorNode;
    if (node === null) {
      return;
    }
    event.preventDefault();
    onActivate(node);
    m.redraw();
  };

  return {
    // $mod is Ctrl on Windows/Linux and Cmd on macOS. Both `KeyA` and `a`
    // are bound: `KeyA` matches event.code so the shortcut keeps working in
    // non-Latin layouts (e.g. Russian produces key="ф"), `a` matches
    // event.key so it keeps working on layouts where A sits elsewhere
    // physically (e.g. AZERTY). tinykeys stops after the first match.
    "$mod+KeyA": (event) => {
      if (!guard(event) || list.is_loading) {
        return;
      }
      event.preventDefault();
      list.selectAll();
      m.redraw();
    },
    "$mod+a": (event) => {
      if (!guard(event) || list.is_loading) {
        return;
      }
      event.preventDefault();
      list.selectAll();
      m.redraw();
    },
    "Delete": (event) => {
      if (!guard(event) || !list.canWrite || list.getSelected().length === 0) {
        return;
      }
      event.preventDefault();
      openRemove(false);
      m.redraw();
    },
    "Shift+Delete": (event) => {
      if (!guard(event) || !list.canWrite || list.getSelected().length === 0) {
        return;
      }
      event.preventDefault();
      openRemove(true);
      m.redraw();
    },
    // Arrow navigation over the rows (roving focus, see FsNodeItemView).
    "ArrowUp": moveCursor(-1, false),
    "Shift+ArrowUp": moveCursor(-1, true),
    "ArrowDown": moveCursor(1, false),
    "Shift+ArrowDown": moveCursor(1, true),
    "ArrowLeft": (event) => {
      if (!guard(event)) {
        return;
      }
      event.preventDefault();
      if (typeof onNavigateUp === "function") {
        onNavigateUp();
      }
    },
    "ArrowRight": activate,
    "Enter": (event) => {
      if (!guard(event) || isActivatableTarget(event.target) || list.is_loading) {
        return;
      }
      const node = list.cursorNode;
      if (node === null || typeof onActivate !== "function") {
        return;
      }
      event.preventDefault();
      onActivate(node);
      m.redraw();
    },
  };
};

/**
 * Install dashboard keybindings on the window.
 *
 * @param {Object} options - Dependencies, see createDashboardKeymap.
 * @returns {Function} Unsubscribe function for the Mithril lifecycle.
 */
export const installDashboardShortcuts = (options) =>
  tinykeys(window, createDashboardKeymap(options));
