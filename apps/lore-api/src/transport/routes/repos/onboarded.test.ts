import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };

const LORE_ROW = {
  id: "1",
  owner: "re-cinq",
  name: "lore",
  full_name: "re-cinq/lore",
  team: "platform",
  onboarded_at: new Date("2026-08-01T00:00:00Z"),
  last_ingested_at: new Date("2026-12-04T09:00:00Z"),
  onboarding_pr_url: "https://github.com/re-cinq/lore/pull/1",
  onboarding_pr_merged: true,
  settings: { auto_review: true, utopia: { kb_id: "kb-1" } },
  outcome_stats: { merged: 3 },
  task_count: 3,
  active_agents: 1,
};

const FLOOR_ROW = {
  ...LORE_ROW,
  id: "2",
  name: "floor",
  full_name: "re-cinq/floor",
  team: null,
  last_ingested_at: null,
  onboarding_pr_merged: false,
};

function poolOf(rows: unknown[], total = rows.length) {
  const pool = makePool();

  pool.query
    .mockResolvedValueOnce({ rows })
    .mockResolvedValueOnce({ rows: [{ total }] });

  return pool;
}

function get(
  query = "",
  pool: unknown = poolOf([]),
  headers: Record<string, string> = AUTH,
) {
  return buildServer(() => pool as never).inject({
    method: "GET",
    url: "/api/repos/onboarded" + query,
    headers,
  });
}

describe("GET /api/repos/onboarded", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("returns re-cinq/lore and re-cinq/floor with their names, team, dates and merged flag, and neither settings, outcome stats nor counts", async () => {
    const res = await get("", poolOf([LORE_ROW, FLOOR_ROW]));

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 200,
      body: {
        repos: [
          {
            full_name: "re-cinq/lore",
            owner: "re-cinq",
            name: "lore",
            team: "platform",
            onboarded_at: "2026-08-01T00:00:00.000Z",
            last_ingested_at: "2026-12-04T09:00:00.000Z",
            onboarding_pr_merged: true,
          },
          {
            full_name: "re-cinq/floor",
            owner: "re-cinq",
            name: "floor",
            team: null,
            onboarded_at: "2026-08-01T00:00:00.000Z",
            last_ingested_at: null,
            onboarding_pr_merged: false,
          },
        ],
        total: 2,
        limit: 100,
        offset: 0,
      },
    });
  });

  it("reads the first 100 repositories when no limit or offset is given", async () => {
    const pool = poolOf([]);

    await get("", pool);

    expect(pool.query.mock.calls[0][1]).toEqual([100, 0]);
  });

  it("reads 1 repository from the second on for limit=1&offset=1 and answers the total of 2", async () => {
    const pool = poolOf([FLOOR_ROW], 2);
    const res = await get("?limit=1&offset=1", pool);

    expect({
      read: pool.query.mock.calls[0][1],
      body: JSON.parse(res.payload),
    }).toMatchObject({
      read: [1, 1],
      body: {
        repos: [{ full_name: "re-cinq/floor" }],
        total: 2,
        limit: 1,
        offset: 1,
      },
    });
  });

  it("reads 100 repositories for limit=500", async () => {
    const pool = poolOf([]);

    await get("?limit=500", pool);

    expect(pool.query.mock.calls[0][1]).toEqual([100, 0]);
  });

  it("returns no repositories and a total of 0 for an org that onboarded none", async () => {
    const res = await get("", poolOf([], 0));

    expect(JSON.parse(res.payload)).toEqual({
      repos: [],
      total: 0,
      limit: 100,
      offset: 0,
    });
  });

  it.each([
    ["limit=0", "?limit=0"],
    ["limit=abc", "?limit=abc"],
    ["offset=-1", "?offset=-1"],
  ])("answers 400 for %s and reads nothing", async (_name, query) => {
    const pool = poolOf([]);
    const res = await get(query, pool);

    expect({ status: res.statusCode, reads: pool.query.mock.calls }).toEqual({
      status: 400,
      reads: [],
    });
  });

  it("answers 503 when lore-api has no database", async () => {
    expect((await get("", null)).statusCode).toBe(503);
  });

  it("answers 500 naming the failure when the read fails", async () => {
    const pool = makePool();

    pool.query.mockRejectedValue(new Error("connection terminated"));
    const res = await get("", pool);

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 500,
      body: { error: "connection terminated" },
    });
  });

  it("answers 403 insufficient scope for a token that holds write but not read", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [{ scopes: ["write"] }] });
    const res = await get("", pool, { authorization: "Bearer write-only" });

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 403,
      body: { error: "insufficient scope" },
    });
  });

  it("answers 401 without a token and reads nothing", async () => {
    const pool = poolOf([]);
    const res = await get("", pool, {});

    expect({ status: res.statusCode, reads: pool.query.mock.calls }).toEqual({
      status: 401,
      reads: [],
    });
  });
});
