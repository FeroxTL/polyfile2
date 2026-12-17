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

  it("supports the object call form", async () => {
    setCsrfCookie("TOKEN-123");
    const request = vi.spyOn(m, "request").mockResolvedValue({ ok: true });

    await apiRequest({ url: "/api/v1/me/", method: "PUT" });

    expect(request).toHaveBeenCalledWith({
      url: "/api/v1/me/",
      method: "PUT",
      headers: { "X-CSRFToken": "TOKEN-123" },
    });
  });
});