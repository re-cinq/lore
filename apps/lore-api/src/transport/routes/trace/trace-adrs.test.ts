import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const { allAdrs } = vi.hoisted(() => ({ allAdrs: vi.fn() }));

vi.mock("@re-cinq/lore-shared/project/graphless-project.js", () => ({
  graphlessTrace: vi.fn(() => ({ allAdrs })),
}));

import { graphlessTrace } from "@re-cinq/lore-shared/project/graphless-project.js";

const originalEnv = { ...process.env };
const get = () =>
  buildServer(() => makePool() as never).inject({
    method: "GET",
    url: "/api/trace/adrs",
    headers: AUTH,
  });

describe("GET /api/trace/adrs", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("returns the cross-repo ADR list from the lore-api trace port", async () => {
    const adrs = [
      {
        repo: "o/r",
        filePath: "adrs/ADR-001-x.md",
        status: { status: "shipped" as const, label: "Accepted" },
      },
      { repo: "o/s", filePath: "adrs/ADR-002-y.md", status: null },
    ];

    allAdrs.mockResolvedValue(adrs);
    const res = await get();

    expect(res.statusCode).toBe(200);
    expect(res.result).toEqual({ adrs });
    expect(vi.mocked(graphlessTrace).mock.calls[0][0]).toBe("lore-api");
  });

  it("returns 500 when the trace read throws", async () => {
    allAdrs.mockRejectedValue(new Error("dgraph boom"));
    const res = await get();

    expect(res.statusCode).toBe(500);
    expect(res.result).toEqual({ error: "dgraph boom" });
  });
});
