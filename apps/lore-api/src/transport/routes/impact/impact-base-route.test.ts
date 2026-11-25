import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };

let pool = makePool();

const base = (headers: Record<string, string>) =>
  buildServer(() => pool as any).inject({
    method: "GET",
    url: "/api/repos/o/r/impact/base",
    headers,
  });

const POINTER = {
  commit_sha: "b".repeat(40),
  updated_at: new Date("2026-11-20T10:00:00Z"),
};

const answerIngestState = (answer: () => Promise<unknown>) =>
  pool.query.mockImplementation(async (sql: string) =>
    /pipeline\.ingest_state/.test(sql) ? answer() : { rows: [] },
  );

describe("GET /api/repos/:owner/:repo/impact/base", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    pool = makePool();
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    delete process.env.LORE_DGRAPH_HTTP;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("returns a null baseline rather than an error when Dgraph is not configured", async () => {
    const res = await base(AUTH);

    expect(res.statusCode).toBe(200);
    expect(res.result).toMatchObject({ graphCommit: null, source: "none" });
  });

  it("answers the test-report pointer of o/r and when it moved as the baseline when Dgraph is not configured", async () => {
    answerIngestState(async () => ({ rows: [POINTER] }));

    const res = await base(AUTH);

    expect(res.result).toEqual({
      graphCommit: "b".repeat(40),
      graphCommitAt: "2026-11-20T10:00:00.000Z",
      source: "ingest-state",
    });
  });

  it("reads the test-report kind of o/r from pipeline.ingest_state", async () => {
    answerIngestState(async () => ({ rows: [POINTER] }));

    await base(AUTH);

    expect(
      pool.query.mock.calls.filter(([sql]) =>
        /pipeline\.ingest_state/.test(String(sql)),
      ),
    ).toEqual([[expect.stringContaining("kind = 'test-report'"), ["o/r"]]]);
  });

  it("returns a null baseline rather than an error when reading pipeline.ingest_state fails", async () => {
    answerIngestState(async () => {
      throw new Error("relation pipeline.ingest_state does not exist");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const res = await base(AUTH);

    expect({ status: res.statusCode, body: res.result }).toEqual({
      status: 200,
      body: { graphCommit: null, graphCommitAt: null, source: "none" },
    });
  });

  it("returns a null baseline rather than an error when Dgraph is not configured and no database is available", async () => {
    const res = await buildServer(() => makePool() as never).inject({
      method: "GET",
      url: "/api/repos/o/r/impact/base",
      headers: AUTH,
    });

    expect({ status: res.statusCode, body: res.result }).toEqual({
      status: 200,
      body: { graphCommit: null, graphCommitAt: null, source: "none" },
    });
  });

  it("returns 401 when the token is unknown", async () => {
    delete process.env.LORE_INGEST_TOKEN;
    const res = await base({ authorization: "Bearer not-a-real-token" });

    expect(res.statusCode).toBe(401);
  });
});
