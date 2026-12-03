import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };

const get = (id: string, pool: ReturnType<typeof makePool>) =>
  buildServer(() => pool as any).inject({
    method: "GET",
    url: `/api/repos/o/r/events/${id}/payload`,
    headers: AUTH,
  });

describe("GET /api/repos/:owner/:repo/events/:id/payload", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("returns the event's payload for a matching repo", async () => {
    const pool = makePool();

    pool.query.mockResolvedValueOnce({
      rows: [{ payload: { tests: [{ id: "t1" }] }, repo: "o/r" }],
    });
    const res = await get("4711", pool);

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.payload)).toEqual({ tests: [{ id: "t1" }] });
    expect(pool.query.mock.calls[0][1]).toEqual(["4711"]);
  });

  it("404s when the row belongs to another repo", async () => {
    const pool = makePool();

    pool.query.mockResolvedValueOnce({
      rows: [{ payload: { tests: [] }, repo: "someone/else" }],
    });

    expect((await get("4711", pool)).statusCode).toBe(404);
  });

  it("returns false, the payload stored with event 4711 of o/r", async () => {
    const pool = makePool();

    pool.query.mockResolvedValueOnce({
      rows: [{ payload: false, repo: "o/r" }],
    });
    const res = await get("4711", pool);

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 200,
      body: false,
    });
  });

  it("404s for event abc, which is no event id, asking Postgres nothing", async () => {
    const pool = makePool();

    expect({
      status: (await get("abc", pool)).statusCode,
      queries: pool.query.mock.calls.length,
    }).toEqual({ status: 404, queries: 0 });
  });

  it("404s when the event does not exist or carries no payload", async () => {
    const pool = makePool();

    pool.query.mockResolvedValueOnce({ rows: [] });

    expect((await get("999", pool)).statusCode).toBe(404);
  });
});
