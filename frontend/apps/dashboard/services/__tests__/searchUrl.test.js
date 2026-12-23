// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  readUrlParams,
  setFromUrlParams,
  updateUrl,
} from "../searchUrl";
import {
  SORT_FIELDS,
  SORT_ORDERS,
} from "../../constants/search";

const mockLocation = (search) => {
  delete window.location;
  window.location = new URL(`https://example.com/search${search}`);
};

describe("readUrlParams()", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns defaults for an empty query string", () => {
    mockLocation("");

    const params = readUrlParams();

    expect(params).toEqual({
      query: "",
      nodeType: null,
      mimeGroup: null,
      modifiedPreset: null,
      modifiedAfter: null,
      modifiedBefore: null,
      sort: SORT_FIELDS.NAME,
      order: SORT_ORDERS.ASC,
    });
  });

  it("reads every supported parameter", () => {
    mockLocation("?q=hello&type=file&mime_group=images&modified=7d&modified_after=2026-01-01" +
      "&modified_before=2026-01-31&sort=modified_at&order=desc");

    const params = readUrlParams();

    expect(params.query).toBe("hello");
    expect(params.nodeType).toBe("file");
    expect(params.mimeGroup).toBe("images");
    expect(params.modifiedPreset).toBe("7d");
    expect(params.modifiedAfter).toBe("2026-01-01");
    expect(params.modifiedBefore).toBe("2026-01-31");
    expect(params.sort).toBe("modified_at");
    expect(params.order).toBe("desc");
  });
});

describe("setFromUrlParams()", () => {
  it("copies parsed params onto the service", () => {
    const service = {
      query: "",
      nodeType: null,
      mimeGroup: null,
      modifiedPreset: null,
      modifiedAfter: null,
      modifiedBefore: null,
      sort: SORT_FIELDS.NAME,
      order: SORT_ORDERS.ASC,
    };

    setFromUrlParams(service, {
      query: "budget",
      nodeType: "file",
      mimeGroup: "spreadsheets",
      modifiedPreset: "today",
      modifiedAfter: "2026-01-01",
      modifiedBefore: "2026-01-02",
      sort: "size",
      order: "desc",
    });

    expect(service.query).toBe("budget");
    expect(service.nodeType).toBe("file");
    expect(service.mimeGroup).toBe("spreadsheets");
    expect(service.modifiedPreset).toBe("today");
    expect(service.modifiedAfter).toBe("2026-01-01");
    expect(service.modifiedBefore).toBe("2026-01-02");
    expect(service.sort).toBe("size");
    expect(service.order).toBe("desc");
  });
});

describe("updateUrl()", () => {
  beforeEach(() => {
    vi.spyOn(window.history, "replaceState").mockImplementation(vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes non-empty params to the URL", () => {
    mockLocation("");
    const service = {
      buildParams: () => ({
        q: "budget",
        type: "file",
        mime_group: null,
        modified: "",
        sort: "name",
        order: "asc",
      }),
    };

    updateUrl(service);

    expect(window.history.replaceState).toHaveBeenCalledWith(
      {},
      "",
      "/search?q=budget&type=file&sort=name&order=asc",
    );
  });

  it("keeps non-empty sort and order params when the query is empty", () => {
    mockLocation("?q=old");
    const service = {
      buildParams: () => ({
        q: "",
        sort: "name",
        order: "asc",
      }),
    };

    updateUrl(service);

    expect(window.history.replaceState).toHaveBeenCalledWith(
      {},
      "",
      "/search?sort=name&order=asc",
    );
  });
});
