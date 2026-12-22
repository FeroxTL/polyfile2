// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { apiRequest } from "../apiRequest";

const setCsrfCookie = (token) => {
  document.cookie = `csrftoken=${token}; path=/`;
};

describe("apiRequest", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.cookie = "csrftoken=; path=/";
  });

  it("passes safe methods through untouched when there is no cookie", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({ ok: true });

    await apiRequest("/api/v1/quota/", { method: "GET" });

    expect(request).toHaveBeenCalledWith("/api/v1/quota/", { method: "GET" });
  });

  it("passes unsafe methods through untouched without a cookie", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({ ok: true });

    await apiRequest("/api/v1/trash/empty/", { method: "POST", body: {} });

    expect(request).toHaveBeenCalledWith("/api/v1/trash/empty/", {
      method: "POST",
      body: {},
    });
  });

  it("echoes the CSRF token back on unsafe methods", async () => {
    setCsrfCookie("TOKEN-123");
    const request = vi.spyOn(m, "request").mockResolvedValue({ ok: true });

    await apiRequest("/api/v1/trash/empty/", { method: "POST" });

    expect(request).toHaveBeenCalledWith("/api/v1/trash/empty/", {
      method: "POST",
      headers: { "X-CSRFToken": "TOKEN-123" },
    });
  });

  it("does not echo the token on safe methods", async () => {
    setCsrfCookie("TOKEN-123");
    const request = vi.spyOn(m, "request").mockResolvedValue({ ok: true });

    await apiRequest("/api/v1/fs-node/", { method: "GET" });

    expect(request).toHaveBeenCalledWith("/api/v1/fs-node/", { method: "GET" });
  });

  it("keeps existing headers when a token is added", async () => {
    setCsrfCookie("TOKEN-123");
    const request = vi.spyOn(m, "request").mockResolvedValue({ ok: true });

    await apiRequest("/api/v1/share/", {
      method: "PATCH",
      headers: { Accept: "application/json" },
    });

    expect(request).toHaveBeenCalledWith("/api/v1/share/", {
      method: "PATCH",
      headers: { Accept: "application/json", "X-CSRFToken": "TOKEN-123" },
    });
  });

  it("does not override an explicit CSRF header", async () => {
    setCsrfCookie("TOKEN-123");
    const request = vi.spyOn(m, "request").mockResolvedValue({ ok: true });

    await apiRequest("/api/v1/trash/empty/", {
      method: "POST",
      headers: { "X-CSRFToken": "OTHER" },
    });

    expect(request).toHaveBeenCalledWith("/api/v1/trash/empty/", {
      method: "POST",
      headers: { "X-CSRFToken": "OTHER" },
    });
  });

  it("never attaches the token to external URLs", async () => {
    setCsrfCookie("TOKEN-123");
    const request = vi.spyOn(m, "request").mockResolvedValue({ ok: true });

    await apiRequest("https://storage.example.com/upload/", { method: "POST" });

    expect(request).toHaveBeenCalledWith("https://storage.example.com/upload/", {
      method: "POST",
    });
  });

  it("attaches queue-shaped fields onto a rejected error without losing the message", async () => {
    const error = new Error("Upload failed");
    error.response = { detail: ["Disk quota exceeded"], limit: "not-a-number" };

    const request = vi.spyOn(m, "request").mockRejectedValue(error);

    await expect(apiRequest("/api/v1/upload/", { method: "POST", body: {} })).rejects.toThrow("Upload failed");

    // The monitor reads these directly off the rejection object; `Object.assign`
    // must keep the original message intact instead of replacing the whole error.
    expect(error.message).toBe("Upload failed");
    expect(error.code).toBe(0);
    expect(error.detail).toBe("Disk quota exceeded");
    expect(error.limit).toBe(null);
    expect(request).toHaveBeenCalledWith("/api/v1/upload/", { method: "POST", body: {} });
  });

  it("passes non-object rejections through untouched", async () => {
    vi.spyOn(m, "request").mockRejectedValue("network down");

    await expect(apiRequest("/api/v1/quota/", { method: "GET" })).rejects.toBe("network down");
  });
});