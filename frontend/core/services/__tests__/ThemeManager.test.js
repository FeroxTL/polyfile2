// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  COLOR_MODE_AUTO,
  COLOR_MODE_DARK,
  COLOR_MODE_LIGHT,
  ThemeManager,
} from "../ThemeManager";

/** Reset the module-level singleton so tests are fully independent. */
const resetThemeManager = () => {
  ThemeManager.initialized = false;
  ThemeManager.mode = COLOR_MODE_AUTO;
  ThemeManager.mediaListener = null;
  document.documentElement.removeAttribute("data-bs-theme");
};

/**
 * Install a `prefers-color-scheme` media query stub whose state can be mutated
 * and whose "change" listeners can be fired manually.
 *
 * Modern browsers expose `addEventListener`; legacy Safari <13 only has the
 * deprecated `addListener`. `useLegacyApi` omits the modern methods so both code
 * paths are exercised. The returned query object is shared across calls to
 * `matchMedia`, matching how a real MediaQueryList behaves.
 */
const installSchemeMock = (matches, useLegacyApi = false) => {
  const listeners = new Set();
  const register = (fn) => listeners.add(fn);
  const unregister = (fn) => listeners.delete(fn);

  // Modern MediaQueryList API: addEventListener(type, fn).
  const modernQuery = {
    matches,
    addEventListener(type, fn) {
      if (type === "change") {
        listeners.add(fn);
      }
    },
    removeEventListener(type, fn) {
      if (type === "change") {
        listeners.delete(fn);
      }
    },
  };

  // Deprecated Safari <13 API: single-argument handlers.
  const legacyQuery = { matches, addListener: register, removeListener: unregister };

  // The same object is returned on every matchMedia() call, like a real
  // MediaQueryList; state can be mutated and listeners fired by hand.
  const query = useLegacyApi ? legacyQuery : modernQuery;

  vi.stubGlobal("matchMedia", () => query);

  return {
    /** Change what the OS currently reports. */
    setMatches(value) {
      query.matches = value;
    },
    /** Dispatch a "change" event to every registered listener. */
    fire() {
      for (const fn of [...listeners]) {
        if (typeof fn === "function") {
          fn();
        }
      }
    },
  };
};

beforeEach(() => {
  resetThemeManager();

  // The jsdom environment has no matchMedia; give every test a benign default
  // so apply()/setMode() work even when the specific test does not need to
  // control the OS state.
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});

afterEach(() => {
  resetThemeManager();
  vi.unstubAllGlobals();
});

describe("ThemeManager init()", () => {
  it("applies an explicit server mode without consulting the OS", () => {
    document.documentElement.setAttribute("data-bs-theme", COLOR_MODE_DARK);

    // The matchMedia stub lets prefersDark() resolve during apply().
    installSchemeMock(true);
    ThemeManager.init();

    expect(ThemeManager.mode).toBe(COLOR_MODE_DARK);
    expect(document.documentElement.dataset.bsTheme).toBe(COLOR_MODE_DARK);
  });

  it("keeps the literal auto token on a system that prefers light", () => {
    // Apply() only flips auto->dark; with a light OS the preference stays the
    // raw "auto" value, which Bootstrap and the browser default resolve later.
    installSchemeMock(false);

    ThemeManager.init();

    expect(ThemeManager.mode).toBe(COLOR_MODE_AUTO);
    expect(document.documentElement.dataset.bsTheme).toEqual("auto");
  });

  it("normalizes an unrecognized server value to auto", () => {
    document.documentElement.setAttribute("data-bs-theme", "solarized");

    installSchemeMock(false);
    ThemeManager.init();

    expect(ThemeManager.mode).toBe(COLOR_MODE_AUTO);
  });

  it("is idempotent: a second init adds no extra listeners", () => {
    const register = vi.fn();
    vi.stubGlobal(
      "matchMedia",
      () => ({ matches: false, addEventListener: register, removeEventListener: vi.fn() })
    );

    ThemeManager.init();
    ThemeManager.init();

    expect(register).toHaveBeenCalledTimes(1);
  });
});

describe("ThemeManager apply()", () => {
  it("resolves auto to dark when the system prefers dark", () => {
    installSchemeMock(true);

    ThemeManager.mode = COLOR_MODE_AUTO;
    ThemeManager.apply();

    expect(document.documentElement.dataset.bsTheme).toBe(COLOR_MODE_DARK);
  });

  it("keeps an explicit mode regardless of the system preference", () => {
    installSchemeMock(true);

    ThemeManager.setMode(COLOR_MODE_LIGHT);

    expect(document.documentElement.dataset.bsTheme).toBe(COLOR_MODE_LIGHT);
    expect(ThemeManager.isAuto()).toBe(false);
  });
});

describe("ThemeManager setMode()", () => {
  it("falls back to auto for an invalid mode", () => {
    installSchemeMock(false);

    ThemeManager.setMode("not-a-theme");

    expect(ThemeManager.mode).toBe(COLOR_MODE_AUTO);
  });

  it("keeps an explicit mode after init, ignoring OS flips", () => {
    // Set an explicit server preference so init() starts in that mode.
    document.documentElement.setAttribute("data-bs-theme", COLOR_MODE_LIGHT);

    const scheme = installSchemeMock(false);
    ThemeManager.init();
    // The OS flips to dark while the user explicitly chose light.
    scheme.setMatches(true);
    scheme.fire();

    expect(document.documentElement.dataset.bsTheme).toBe(COLOR_MODE_LIGHT);
  });
});

describe("ThemeManager OS change listener", () => {
  it("re-resolves auto when the system switches, and only while auto", () => {
    const scheme = installSchemeMock(true);
    // The tag resolves mode to auto, then applies dark on a dark-preferring OS.
    ThemeManager.init();

    // The system flips to light; still auto, so apply() re-runs.
    scheme.setMatches(false);
    scheme.fire();

    // Still auto, so apply() ran; auto + light => "auto" token.
    expect(document.documentElement.dataset.bsTheme).toEqual("auto");
  });

  it("ignores OS changes when an explicit mode is active", () => {
    const scheme = installSchemeMock(true);
    // The user explicitly chose dark.
    ThemeManager.setMode(COLOR_MODE_DARK);

    // The OS would flip to light, but the explicit choice must win.
    scheme.setMatches(false);
    scheme.fire();

    expect(document.documentElement.dataset.bsTheme).toBe(COLOR_MODE_DARK);
  });

  it("uses the deprecated addListener on legacy engines", () => {
    const register = vi.fn();
    vi.stubGlobal(
      "matchMedia",
      () => ({ matches: false, addListener: register, removeListener: vi.fn() })
    );

    ThemeManager.init();

    expect(register).toHaveBeenCalledTimes(1);
  });
});

describe("ThemeManager.isAuto()", () => {
  it("is true only for auto mode", () => {
    ThemeManager.setMode(COLOR_MODE_LIGHT);
    expect(ThemeManager.isAuto()).toBe(false);

    ThemeManager.setMode(COLOR_MODE_DARK);
    expect(ThemeManager.isAuto()).toBe(false);

    ThemeManager.setMode(COLOR_MODE_AUTO);
    expect(ThemeManager.isAuto()).toBe(true);
  });
});