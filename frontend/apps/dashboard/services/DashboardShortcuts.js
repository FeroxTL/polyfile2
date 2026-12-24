import m from "mithril";
import { tinykeys } from "tinykeys";

import { isGridViewMode } from "@polyfile/core/components/FsNodeListView";
import { isModalOpen } from "@polyfile/core/ui-kit/modal";
import { loadFileViewMode } from "../utils/fileViewMode";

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
 * Column count of the rendered tile grid, read from the computed style of the
 * `.fsnode-grid` container: the count is CSS-driven and viewport dependent.
 * Falls back to one column, which keeps the movement linear.
 */
const readGridColumns = () => {
  const grid = document.querySelector(".fsnode-grid");
  const tracks = grid ? getComputedStyle(grid).gridTemplateColumns.trim() : "";
  return tracks ? tracks.split(/\s+/u).length : 1;
};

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
 * @param {Function} [options.getGridColumns] - Column count of the tile grid,
 *   defaults to reading it from the rendered `.fsnode-grid` container.
 * @returns {Object} Keybinding map for tinykeys.
 */
export const createDashboardKeymap = ({
  list,
  openRemove,
  onActivate,
  onNavigateUp,
  getGridColumns = readGridColumns,
}) => {
  const guard = (event) => !isModalOpen() && !isTypingTarget(event);

  // Tile modes walk the rendered grid: up/down skip a whole row, right steps
  // to the next tile. List modes move linearly; the right arrow does nothing.
  const isGrid = () => isGridViewMode(loadFileViewMode());
  const verticalDelta = (base) => (isGrid() ? base * getGridColumns() : base);

  const moveCursor = (deltaFor, extend) => (event) => {
    if (!guard(event) || list.is_loading) {
      return;
    }
    const delta = deltaFor();
    if (delta === null) {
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
    "ArrowUp": moveCursor(() => verticalDelta(-1), false),
    "Shift+ArrowUp": moveCursor(() => verticalDelta(-1), true),
    "ArrowDown": moveCursor(() => verticalDelta(1), false),
    "Shift+ArrowDown": moveCursor(() => verticalDelta(1), true),
    // Tile modes step to the previous tile; list modes go to the parent.
    "ArrowLeft": (event) => {
      if (isGrid()) {
        moveCursor(() => -1, false)(event);
        return;
      }
      if (!guard(event)) {
        return;
      }
      event.preventDefault();
      if (typeof onNavigateUp === "function") {
        onNavigateUp();
      }
    },
    // Tile modes step to the next tile; list modes do nothing (a row opens
    // via Enter or double-click only).
    "ArrowRight": moveCursor(() => (isGrid() ? 1 : null), false),
    // Shift variants extend the anchored range one tile in grid modes. They
    // must be bound separately: tinykeys skips the bare Arrow bindings while
    // Shift is held. List modes have no horizontal cursor movement, so the
    // Shift variants do nothing there.
    "Shift+ArrowLeft": (event) => {
      if (isGrid()) {
        moveCursor(() => -1, true)(event);
      }
    },
    "Shift+ArrowRight": (event) => {
      if (isGrid()) {
        moveCursor(() => 1, true)(event);
      }
    },
    // Space toggles the cursor row's selection, like Ctrl+click on the row.
    // The browser scrolls on Space, so the default must be prevented. A
    // focused button/link keeps its native Space activation.
    "Space": (event) => {
      if (!guard(event) || list.is_loading || isActivatableTarget(event.target)) {
        return;
      }
      const node = list.cursorNode;
      if (node === null) {
        return;
      }
      event.preventDefault();
      list.selectFsNode(node, { additive: true });
      m.redraw();
    },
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
