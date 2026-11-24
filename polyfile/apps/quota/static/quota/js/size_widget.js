/**
 * Byte-size admin widget.
 *
 * The real form field is a hidden input that always holds whole bytes. This
 * script adds a nameless visible number input and a unit selector (B/KB/MB/
 * GB/TB) next to it and keeps the hidden field in sync on every keystroke or
 * unit change, so the displayed value never jumps and no submit-time
 * conversion is needed.
 */
(function (global, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    // Vitest / CommonJS: expose the pure helpers only, skip the DOM wiring.
    module.exports = api;
  }
  if (global.document) {
    api.autoInit(global.document);
  }
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";

  const ATTR = "data-size-unit-select";
  const UNITS = ["B", "KB", "MB", "GB", "TB"];
  const MULTIPLIERS = {
    B: 1,
    KB: 1024,
    MB: 1024 ** 2,
    GB: 1024 ** 3,
    TB: 1024 ** 4,
  };
  const HUNDRED = 100;

  /** Round to two decimals and strip the trailing ".0" for clean display. */
  const formatAmount = (value) => String(Math.round(value * HUNDRED) / HUNDRED);

  /**
   * Convert the displayed amount into whole bytes.
   * Returns null for blank/invalid input so the field is left untouched.
   */
  const toBytes = (rawValue, unit) => {
    const multiplier = MULTIPLIERS[unit];
    if (multiplier === undefined) {
      throw new RangeError(`Unknown size unit: ${unit}`);
    }
    if (rawValue === null || rawValue === "") {
      return null;
    }
    const value = Number.parseFloat(rawValue);
    if (!Number.isFinite(value) || value < 0) {
      return null;
    }
    return Math.round(value * multiplier);
  };

  /** Largest unit in which `bytes` is at least 1 (anything < 1 KB stays B). */
  const pickUnit = (bytes) => {
    if (!Number.isFinite(bytes)) {
      return "B";
    }
    let unit = "B";
    for (const candidate of UNITS) {
      if (bytes >= MULTIPLIERS[candidate]) {
        unit = candidate;
      }
    }
    return unit;
  };

  /** Split bytes into the { value, unit } pair to show in the widget. */
  const fromBytes = (bytes) => {
    if (!Number.isFinite(bytes)) {
      return { value: "", unit: "B" };
    }
    const unit = pickUnit(bytes);
    return { value: formatAmount(bytes / MULTIPLIERS[unit]), unit };
  };

  const wireInput = (hidden, doc) => {
    const state = { unit: "B" };
    const wrapper = doc.createElement("span");
    wrapper.className = "size-widget-display";
    hidden.insertAdjacentElement("afterend", wrapper);

    // Nameless on purpose: only the hidden field is submitted.
    const visible = doc.createElement("input");
    visible.type = "number";
    visible.min = "0";
    visible.step = "any";
    visible.className = "size-widget-visible";
    visible.setAttribute("aria-label", "Size amount");

    const select = doc.createElement("select");
    select.className = "size-widget-unit";
    select.setAttribute("aria-label", "Size unit");
    for (const unit of UNITS) {
      const option = doc.createElement("option");
      option.value = unit;
      option.textContent = unit;
      select.appendChild(option);
    }
    wrapper.append(visible, select);

    if (hidden.value !== "") {
      const bytes = Number.parseInt(hidden.value, 10);
      if (Number.isFinite(bytes)) {
        const display = fromBytes(bytes);
        visible.value = display.value;
        select.value = display.unit;
        state.unit = display.unit;
      }
    }

    // The hidden field is the single source of truth at submit time.
    const sync = () => {
      const bytes = toBytes(visible.value, state.unit);
      hidden.value = bytes === null ? "" : String(bytes);
    };
    visible.addEventListener("input", sync);
    select.addEventListener("change", () => {
      // Keep the typed amount; only the unit is reinterpreted.
      state.unit = select.value;
      sync();
    });
  };

  const init = (doc) => {
    doc.querySelectorAll(`input[${ATTR}]`).forEach((hidden) => wireInput(hidden, doc));
  };

  const autoInit = (doc) => {
    if (doc.readyState === "loading") {
      doc.addEventListener("DOMContentLoaded", () => init(doc));
    } else {
      init(doc);
    }
  };

  return { ATTR, UNITS, MULTIPLIERS, formatAmount, toBytes, pickUnit, fromBytes, wireInput, init, autoInit };
});
