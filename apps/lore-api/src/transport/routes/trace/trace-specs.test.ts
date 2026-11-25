import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const { allSpecs } = vi.hoisted(() => ({ allSpecs: vi.fn() }));

vi.mock("@re-cinq/lore-shared/project/graphless-project.js", () => ({
  graphlessTrace: vi.fn(() => ({ allSpecs })),
}));

import { graphlessTrace } from "@re-cinq/lore-shared/project/graphless-project.js";

const originalEnv = { ...process.env };
const get = () =>
  buildServer(() => makePool() as never).inject({
    method: "GET",
    url: "/api/trace/specs",
    headers: AUTH,
  });

describe("GET /api/trace/specs", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("returns the cross-repo spec list from the lore-api trace port", async () => {
    const specs = [
      {
        repo: "o/r",
        filePath: "specs/a/spec.md",
        status: { status: "draft" as const, label: "Draft" },
      },
      { repo: "o/s", filePath: "specs/b/spec.md", status: null },
    ];

    allSpecs.mockResolvedValue(specs);
    const res = await get();

    expect(res.statusCode).toBe(200);
    expect(res.result).toEqual({ specs });
    expect(vi.mocked(graphlessTrace).mock.calls[0][0]).toBe("lore-api");
  });

  it("returns 500 when the trace read throws", async () => {
    allSpecs.mockRejectedValue(new Error("dgraph boom"));
    const res = await get();

    expect(res.statusCode).toBe(500);
    expect(res.result).toEqual({ error: "dgraph boom" });
  });
});
