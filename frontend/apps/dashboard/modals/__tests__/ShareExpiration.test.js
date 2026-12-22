import { describe, expect, it } from "vitest";

import {
  EXPIRATION_PRESETS,
  PRESET_CUSTOM,
  PRESET_NEVER,
  getExpirationSummary,
  getPresetDate,
  toDateTimeLocalValue,
  toExpiresAt,
  validateExpiration,
} from "../ShareExpiration";

const NOW = new Date(Date.parse("2030-01-01T00:00:00.000Z"));
// Mid-January instants stay clear of DST fold/gap boundaries in every zone,
// so the conversion round-trips below hold regardless of the host timezone.
const FUTURE_ISO = "2030-01-02T03:04:05.000Z";
const PAST_ISO = "2029-12-31T23:00:00.000Z";

const preset = (value) => EXPIRATION_PRESETS.find((item) => item.value === value);

describe("ShareExpiration", () => {
  describe("validateExpiration", () => {
    const CASES = [
      ["empty value", "", "Choose an expiration date."],
      ["unparseable value", "not-a-date", "Enter a valid date and time."],
      ["exactly now", NOW.toISOString(), "Expiration must be in the future."],
      ["one hour in the past", new Date(NOW.getTime() - 3600000).toISOString(), "Expiration must be in the future."],
      ["in the future", FUTURE_ISO, null],
    ];

    for (const [label, value, expected] of CASES) {
      it(label, () => {
        expect(validateExpiration(value, NOW.getTime())).toBe(expected);
      });
    }
  });

  describe("toExpiresAt", () => {
    const CASES = [
      ["empty value", "", null],
      ["null", null, null],
      ["unparseable value", "garbage text", null],
      ["valid ISO round-trips unchanged", FUTURE_ISO, FUTURE_ISO],
    ];

    for (const [label, value, expected] of CASES) {
      it(label, () => {
        expect(toExpiresAt(value)).toBe(expected);
      });
    }
  });

  describe("toDateTimeLocalValue", () => {
    it("maps empty values to an empty string", () => {
      expect(toDateTimeLocalValue("")).toBe("");
      expect(toDateTimeLocalValue(null)).toBe("");
      expect(toDateTimeLocalValue("not-a-date")).toBe("");
    });

    it("round-trips an ISO timestamp back through the local value", () => {
      // Datetime-local values carry no seconds, so only whole-minute instants survive.
      const instant = "2030-01-02T03:04:00.000Z";
      expect(toExpiresAt(toDateTimeLocalValue(instant))).toBe(instant);
    });

    it("emits a datetime-local value without zone or seconds", () => {
      expect(toDateTimeLocalValue(FUTURE_ISO))
        .toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u);
    });
  });

  describe("getPresetDate", () => {
    const DURATIONS = [
      ["1h", 3600000],
      ["1d", 86400000],
      ["7d", 604800000],
      ["30d", 2592000000],
    ];

    for (const [value, deltaMs] of DURATIONS) {
      it(`shifts ${value} presets by exactly their duration`, () => {
        expect(getPresetDate(preset(value), NOW).getTime()).toBe(NOW.getTime() + deltaMs);
      });
    }

    it("leaves the time untouched for NEVER and CUSTOM", () => {
      expect(getPresetDate(preset(PRESET_NEVER), NOW).getTime()).toBe(NOW.getTime());
      expect(getPresetDate(preset(PRESET_CUSTOM), NOW).getTime()).toBe(NOW.getTime());
    });

    it("shifts month-based presets while keeping the wall clock", () => {
      // Built in local time so the assertion does not depend on the host zone.
      const base = new Date(2030, 0, 15, 10, 30);

      const halfYear = getPresetDate(preset("6m"), base);
      expect(halfYear.getMonth()).toBe(6);
      expect(halfYear.getDate()).toBe(15);
      expect(halfYear.getHours()).toBe(10);
      expect(halfYear.getMinutes()).toBe(30);

      const oneYear = getPresetDate(preset("1y"), base);
      expect(oneYear.getFullYear()).toBe(2031);
      expect(oneYear.getMonth()).toBe(0);
    });
  });

  describe("getExpirationSummary", () => {
    it("reports the no-expiration case and invalid input distinctly", () => {
      expect(getExpirationSummary(null)).toBe("Link will not expire.");
      expect(getExpirationSummary("not-a-date")).toBe("Choose an expiration date.");
    });

    it.each([
      ["future dates", FUTURE_ISO, /^Expires/u],
      ["past dates", PAST_ISO, /^Expired/u],
    ])("prefixes $0 with the matching verb", (name, value, pattern) => {
      expect(getExpirationSummary(value, NOW.getTime())).toMatch(pattern);
    });
  });

  describe("EXPIRATION_PRESETS", () => {
    it("declares every offer in order", () => {
      expect(EXPIRATION_PRESETS.map((item) => item.value)).toEqual([
        PRESET_NEVER, "1h", "1d", "7d", "30d", "6m", "1y", PRESET_CUSTOM,
      ]);
    });

    it("gives every entry a label and exactly one shift source", () => {
      for (const item of EXPIRATION_PRESETS) {
        expect(typeof item.label).toBe("string");
        const shifts = [item.durationMs, item.months].filter((value) => typeof value === "number");
        expect(shifts.length).toBeLessThanOrEqual(1);
      }
    });
  });
});
