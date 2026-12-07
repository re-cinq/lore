import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import {
  answerMirrorRecords,
  startMirror,
  type MirrorServer,
} from "./impact-store.fixtures.js";

const originalEnv = { ...process.env };

let pool = makePool();

const base = (headers: Record<string, string>) =>
  buildServer(() => pool as any).inject({
    method: "GET",
    url: "/api/repos/o/r/impact/base",
    headers,
  });

const POINTER = {
  commit: "b".repeat(40),
  at: new Date("2026-11-20T10:00:00Z"),
};

let mirror: MirrorServer;

beforeAll(async () => {
  mirror = await startMirror();
});

afterAll(() => mirror.close());

const useMirror = (coverage?: { commit: string; at: Date }) => {
  process.env.LORE_TRACE_BACKEND = "utopia";
  process.env.UTOPIA_API_URL = mirror.url;
  process.env.UTOPIA_TOKEN = "utp_test";
  answerMirrorRecords(pool, coverage);
};

describe("GET /api/repos/:owner/:repo/impact/base", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    pool = makePool();
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    delete process.env.LORE_DGRAPH_HTTP;
    delete process.env.LORE_TRACE_BACKEND;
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

  it("answers the commit the Utopia coverage mirror recorded for o/r, and when, under LORE_TRACE_BACKEND=utopia", async () => {
    useMirror(POINTER);

    const res = await base(AUTH);

    expect(res.result).toEqual({
      graphCommit: "b".repeat(40),
      graphCommitAt: "2026-11-20T10:00:00.000Z",
      source: "utopia-mirror",
    });
  });

  it("answers the Utopia coverage mirror's commit for o/r, whose settings name knowledge_layer utopia, though LORE_TRACE_BACKEND is unset", async () => {
    useMirror(POINTER);
    delete process.env.LORE_TRACE_BACKEND;
    const records = pool.query.getMockImplementation();

    pool.query.mockImplementation(async (sql: string, params?: unknown[]) =>
      sql.includes("knowledge_layer")
        ? { rows: [{ layer: "utopia" }] }
        : records!(sql, params),
    );

    const res = await base(AUTH);

    expect(res.result).toEqual({
      graphCommit: "b".repeat(40),
      graphCommitAt: "2026-11-20T10:00:00.000Z",
      source: "utopia-mirror",
    });
  });

  it("answers an unstamped baseline, not the Utopia mirror's commit, when o/r's settings cannot be read, though LORE_TRACE_BACKEND=utopia could answer", async () => {
    useMirror(POINTER);
    process.env.LORE_TRACE_BACKEND = "utopia";
    const records = pool.query.getMockImplementation();

    pool.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      enforceTrue(!sql.includes("knowledge_layer"), Error, "connection reset");

      return records!(sql, params);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await base(AUTH);

    expect(res.result).toEqual({
      graphCommit: null,
      graphCommitAt: null,
      source: "none",
    });
  });

  it("reads the utopia-coverage kind of o/r from pipeline.ingest_state, not the test-report pointer", async () => {
    useMirror(POINTER);

    await base(AUTH);

    expect(
      pool.query.mock.calls
        .filter(([sql]) => /pipeline\.ingest_state/.test(String(sql)))
        .map(([, params]) => params),
    ).toEqual([["o/r", "utopia-coverage", "utopia-coverage-began"]]);
  });

  it("returns a null baseline rather than an error when reading pipeline.ingest_state fails", async () => {
    useMirror();
    const answer = pool.query.getMockImplementation();

    pool.query.mockImplementation(async (sql: unknown, params?: unknown) =>
      /pipeline\.ingest_state/.test(String(sql))
        ? Promise.reject(
            new Error("relation pipeline.ingest_state does not exist"),
          )
        : (answer?.(sql, params) ?? { rows: [], rowCount: 0 }),
    );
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
