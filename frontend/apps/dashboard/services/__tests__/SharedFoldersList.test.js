import { afterEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { SharedFoldersListService } from "../SharedFoldersList";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SharedFoldersListService.loadAll()", () => {
  it("loads every section from the unified endpoint", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({ items: [] });
    const service = new SharedFoldersListService();

    await service.loadAll();

    const calls = request.mock.calls.map(([url, config]) => [url, config.params]);
    expect(calls).toEqual([
      ["/api/v1/access-grants/", { direction: "incoming", status: "pending" }],
      ["/api/v1/access-grants/", { direction: "incoming", status: "accepted" }],
      ["/api/v1/access-grants/", { direction: "outgoing" }],
    ]);
    expect(service.sections.outgoing).toEqual([]);
  });

  it("stores the error and empties the section on failure", async () => {
    const error = new Error("boom");
    vi.spyOn(m, "request").mockRejectedValue(error);
    const service = new SharedFoldersListService();

    await service.loadSection("grants");

    expect(service.errors.grants).toBe(error);
    expect(service.sections.grants).toEqual([]);
    expect(service.isLoading.grants).toBe(false);
  });
});

describe("SharedFoldersListService.act()", () => {
  it("accepts an offer and reloads offers and grants", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({ id: "g1", state: "accepted" });
    const service = new SharedFoldersListService();

    await service.act("g1", "accept");

    const calls = request.mock.calls.map(([url, config]) => [url, config.method, config.params ?? null]);
    expect(calls[0]).toEqual(["/api/v1/access-grants/g1/accept/", "POST", null]);
    expect(calls.slice(1)).toEqual([
      ["/api/v1/access-grants/", "GET", { direction: "incoming", status: "pending" }],
      ["/api/v1/access-grants/", "GET", { direction: "incoming", status: "accepted" }],
    ]);
  });

  it("declines an offer and reloads outgoing as well", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({ id: "g1", state: "declined" });
    const service = new SharedFoldersListService();

    await service.act("g1", "decline");

    const calls = request.mock.calls.map(([url, config]) => [url, config.params ?? null]);
    expect(calls).toContainEqual(["/api/v1/access-grants/g1/decline/", null]);
    expect(calls).toContainEqual(["/api/v1/access-grants/", { direction: "outgoing" }]);
  });

  it("leaves an accepted grant and reloads grants", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({ id: "g1", state: "left" });
    const service = new SharedFoldersListService();

    await service.act("g1", "leave");

    const calls = request.mock.calls.map(([url, config]) => [url, config.params ?? null]);
    expect(calls[0]).toEqual(["/api/v1/access-grants/g1/leave/", null]);
    expect(calls).toContainEqual([
      "/api/v1/access-grants/",
      { direction: "incoming", status: "accepted" },
    ]);
  });

  it("stores an action error and clears it when the view reloads", async () => {
    const request = vi.spyOn(m, "request")
      .mockRejectedValueOnce({ response: { detail: "Daily limit reached" } })
      .mockResolvedValue({ items: [] });
    const service = new SharedFoldersListService();

    await expect(service.act("g1", "accept")).rejects.toBeDefined();
    expect(service.actionError).toBe("Daily limit reached");

    await service.loadAll();
    expect(service.actionError).toBeNull();
  });
});

describe("SharedFoldersListService.resend()", () => {
  it("re-sends the offer to the same user and reloads outgoing", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({
      id: "g1",
      state: "pending",
    });
    const service = new SharedFoldersListService();

    await service.resend({ id: "g1", node_id: "n1", user_id: 7, role: "editor" });

    expect(request.mock.calls[0]).toEqual([
      "/api/v1/fs-node/n1/access-grants/",
      { method: "POST", body: { role: "editor", user_id: 7 } },
    ]);
    expect(request.mock.calls[1]).toEqual([
      "/api/v1/access-grants/",
      { method: "GET", params: { direction: "outgoing" } },
    ]);
  });

  it("stores a resend error", async () => {
    vi.spyOn(m, "request").mockRejectedValue({
      response: { detail: "This user can not receive sharing offers" },
    });
    const service = new SharedFoldersListService();

    await expect(service.resend({ node_id: "n1", user_id: 7, role: "viewer" }))
      .rejects.toBeDefined();
    expect(service.actionError).toBe("This user can not receive sharing offers");
  });
});

describe("SharedFoldersListService.cancelOffer()", () => {
  it("deletes the grant and reloads outgoing", async () => {
    const request = vi.spyOn(m, "request").mockResolvedValue({});
    const service = new SharedFoldersListService();

    await service.cancelOffer({ id: "g1", node_id: "n1" });

    const calls = request.mock.calls.map(([url, config]) => [url, config.method, config.params ?? null]);
    expect(calls).toContainEqual(["/api/v1/fs-node/n1/access-grants/g1/", "DELETE", null]);
    expect(calls).toContainEqual(["/api/v1/access-grants/", "GET", { direction: "outgoing" }]);
  });
});
