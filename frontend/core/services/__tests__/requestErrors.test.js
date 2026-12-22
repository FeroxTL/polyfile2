import { describe, expect, it } from "vitest";

import { parseRequestError } from "../requestErrors";

describe("parseRequestError", () => {
  it("maps a full conflict envelope onto the queue shape", () => {
    const error = {
      code: 409,
      response: {
        error_id: "FsNodeExistsError",
        detail: ["A file with this name already exists"],
        existing_node_id: "11111111-1111-1111-1111-111111111111",
        existing_type: "file",
        suggested_name: "report (3).txt",
      },
    };

    expect(parseRequestError(error)).toEqual({
      code: 409,
      errorId: "FsNodeExistsError",
      detail: "A file with this name already exists",
      existingNodeId: "11111111-1111-1111-1111-111111111111",
      existingType: "file",
      suggestedName: "report (3).txt",
      retryable: false,
      isConflict: true,
      dimension: null,
      limit: null,
      used: null,
      remaining: null,
    });
  });

  it("joins array details and falls back to response.message", () => {
    expect(parseRequestError({ response: { message: "Upload rejected" } }).detail).toBe("Upload rejected");

    const joined = parseRequestError({
      response: { detail: ["Field required", "Too large"] },
    });
    expect(joined.detail).toBe("Field required; Too large");
  });

  it("flattens DRF-style field errors", () => {
    const error = {
      response: { detail: { name: ["Must be unique"], size: ["Too big"] } },
    };

    expect(parseRequestError(error).detail).toBe("Must be unique; Too big");
  });

  it("returns an empty detail for anything that is not string-like", () => {
    expect(parseRequestError(null).detail).toBe("");
    expect(parseRequestError({ response: {} }).detail).toBe("");
    expect(parseRequestError({ response: { detail: 42 } }).detail).toBe("");
  });

  it("detects conflicts via error id or HTTP status", () => {
    expect(parseRequestError({ response: { error_id: "FsNodeExistsError" } }).isConflict).toBe(true);
    expect(parseRequestError({ code: 409 }).isConflict).toBe(true);
    expect(parseRequestError({ code: 403, response: { detail: "Forbidden" } }).isConflict).toBe(false);
  });

  it("treats network errors, server faults and concurrency caps as retryable", () => {
    expect(parseRequestError(null).retryable).toBe(true);
    expect(parseRequestError({ code: 502 }).retryable).toBe(true);
    expect(parseRequestError({ response: { error_id: "TooManyConcurrentUploads" } }).retryable).toBe(true);
    expect(parseRequestError({ code: 413, response: { detail: "Too large" } }).retryable).toBe(false);
    expect(parseRequestError({ code: 409, response: { error_id: "FsNodeExistsError" } }).retryable).toBe(false);
  });

  it("carries quota context only for numeric fields", () => {
    const error = {
      response: { dimension: "size", limit: 1048576, used: 999, remaining: 496 },
    };

    expect(parseRequestError(error)).toMatchObject({
      dimension: "size",
      limit: 1048576,
      used: 999,
      remaining: 496,
    });

    const textual = parseRequestError({ response: { limit: "10 GB" } });
    expect(textual).toMatchObject({ dimension: null, limit: null, used: null, remaining: null });
  });

  it("returns safe defaults for an empty rejection", () => {
    expect(parseRequestError({})).toEqual({
      code: 0,
      errorId: "",
      detail: "",
      existingNodeId: null,
      existingType: null,
      suggestedName: null,
      retryable: true,
      isConflict: false,
      dimension: null,
      limit: null,
      used: null,
      remaining: null,
    });
  });
});