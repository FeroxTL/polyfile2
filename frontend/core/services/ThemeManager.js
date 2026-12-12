/**
 * Theme (Bootstrap ``data-bs-theme``) state for the client.
 *
 * The server renders an explicit choice into ``<html data-bs-theme>`` before
 * any script runs, so light/dark needs no round trip and cannot flash. When the
 * attribute is absent the preference is ``auto``, which means "follow the OS":
 * the resolved mode is computed here and kept in sync with a change listener.
 *
 * Bootstrap has no ``auto`` theme of its own, so every applied value is light
 * or dark. Call {@link ThemeManager.init} before mounting the SPA: it applies
 * the current mode to ``<html>`` for the very first time.
 */
const MEDIA_QUERY = "(prefers-color-scheme: dark)";

export const COLOR_MODE_AUTO = "auto";
export const COLOR_MODE_LIGHT = "light";
export const COLOR_MODE_DARK = "dark";

const VALID_MODES = new Set([COLOR_MODE_AUTO, COLOR_MODE_LIGHT, COLOR_MODE_DARK]);

/**
 * Normalize a mode value coming from the DOM or storage.
 *
 * @param {string|null} value - Raw ``data-bs-theme`` value.
 * @returns {string} One of `auto`, `light`, `dark`; `auto` when unknown.
 */
const normalize = (value) => (VALID_MODES.has(value) ? value : COLOR_MODE_AUTO);

/** Read the mode the server rendered into ``<html data-bs-theme>``. */
const readServerMode = () => normalize(document.documentElement.dataset.bsTheme || null);

/** Whether the OS currently asks for a dark UI. */
const prefersDark = () => window.matchMedia(MEDIA_QUERY).matches;

/** Whether ``matchMedia`` supports modern change listeners (older Safari). */
const canListenToSchemeChange = (mediaQuery) => typeof mediaQuery.addEventListener === "function";

export const ThemeManager = {
  /** Resolved preference: `auto`, `light` or `dark`. */
  mode: COLOR_MODE_AUTO,

  /** Subscribe once; later calls keep the same listeners in place. */
  init() {
    if (this.initialized) {
      return;
    }
    this.initialized = true;

    // An explicit server value wins; a missing attribute means "auto".
    this.mode = readServerMode();

    this.apply();
    this.listenToSchemeChange();
  },

  initialized: false,

  /** Apply the current mode to ``<html>`` without touching storage. */
  apply() {
    document.documentElement.dataset.bsTheme = this.mode === COLOR_MODE_AUTO && prefersDark()
      ? COLOR_MODE_DARK
      : this.mode;
  },

  /**
   * Change the mode locally, without touching the server.
   *
   * Callers persist the choice through the appearance endpoint afterwards; on
   * failure they revert with {@link ThemeManager.setMode} back to the saved one.
   *
   * @param {string} mode - `auto`, `light` or `dark`.
   * @returns {void}
   */
  setMode(mode) {
    this.mode = normalize(mode);
    this.apply();
  },

  /** Whether the user picked a theme instead of following the system. */
  isAuto() {
    return this.mode === COLOR_MODE_AUTO;
  },

  /** Follow system changes while the mode is `auto`. */
  listenToSchemeChange() {
    const mediaQuery = window.matchMedia(MEDIA_QUERY);
    // `auto` means "follow the OS", so a system change has to re-resolve.
    const onChange = () => {
      if (this.isAuto()) {
        this.apply();
      }
    };

    if (canListenToSchemeChange(mediaQuery)) {
      mediaQuery.addEventListener("change", onChange);
      this.mediaListener = () => mediaQuery.removeEventListener("change", onChange);
      return;
    }

    // Safari < 13 and other legacy engines only expose the deprecated API.
    mediaQuery.addListener(onChange);
    this.mediaListener = () => mediaQuery.removeListener(onChange);
  },
};
