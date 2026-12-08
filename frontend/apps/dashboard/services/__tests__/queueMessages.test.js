// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import {
  MESSAGE_KEYS,
  message,
  resolveMessage,
} from "../queueMessages";

const KINDS = ["upload", "copy", "move"];

// Every queue kind must expose the full key set, so no manager can render an
// undefined string and a missing translation cannot slip through unnoticed.
describe("queue message catalog", () => {
  it("defines every base key for every kind", () => {
    for (const kind of KINDS) {
      for (const key of MESSAGE_KEYS) {
        expect(() => resolveMessage(kind, key, { name: "f.pdf", size: 1 }))
          .not.toThrow();
      }
    }
  });

  it("resolves placeholder messages with the interpolated values", () => {
    expect(resolveMessage("upload", "error_network", { name: "a.pdf" }))
      .toContain("a.pdf");
    expect(resolveMessage("copy", "error_default", { name: "b.txt" }))
      .not.toContain("{name}");
  });

  it("throws on an unknown kind or missing key instead of rendering junk", () => {
    expect(() => message("delete", "idle")).toThrow(/Unknown queue kind/u);
    expect(() => resolveMessage("upload", "not_a_key", {}))
      .toThrow(/Missing monitor message key/u);
  });
});
