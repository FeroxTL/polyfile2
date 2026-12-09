import m from "mithril";

const REDRAW_FALLBACK_MS = 16;
let redrawScheduled = false;

/**
 * Coalesce bursts of state changes into one Mithril redraw per frame.
 *
 * Queue managers call this on every mutation; multiple mutations within the
 * same frame must not trigger a redraw storm. Logical unit tests run without
 * a DOM, where Mithril's redraw loop is unavailable and nothing happens.
 */
export const scheduleRedraw = () => {
  if (typeof window === "undefined" || redrawScheduled) {
    return;
  }
  redrawScheduled = true;
  const schedule = typeof requestAnimationFrame === "function"
    ? (callback) => requestAnimationFrame(callback)
    : (callback) => setTimeout(callback, REDRAW_FALLBACK_MS);
  schedule(() => {
    redrawScheduled = false;
    m.redraw();
  });
};
