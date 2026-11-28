import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };
const get = (pool: unknown, url = "/api/repo-status?repo=o/r") =>
  buildServer(() => pool as any).inject({ method: "GET", url, headers: AUTH });

describe("GET /api/repo-status", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("refuses the shared token with 503 when pool is null", async () => {
    const res = await get(null);

    expect(res.statusCode).toBe(503);
    expect(res.result).toEqual({ error: "shared_token_use_unrecorded" });
  });

  it("returns onboarded:false when no repo param", async () => {
    const res = await get(makePool(), "/api/repo-status");

    expect(res.result).toEqual({ onboarded: false });
  });

  it("returns onboarded:false with repo when repo not in DB", async () => {
    const pool = makePool();

    pool.query.mockResolvedValueOnce({ rows: [] });
    const res = await get(pool);

    expect(res.result).toEqual({ onboarded: false, repo: "o/r" });
  });

  it("returns full stats with stale=false for a fresh repo", async () => {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({
        rows: [
          { settings: { auto_review: true }, last_ingested_at: new Date() }, // eslint-disable-line re-lint/no-nondeterministic-tests -- clock pinned for the file by useRateLimitSafeClock()
        ],
      })
      .mockResolvedValueOnce({ rows: [{ c: "1" }] })
      .mockResolvedValueOnce({ rows: [{ c: "2" }] })
      .mockResolvedValueOnce({ rows: [{ c: "5" }] });
    const res = await get(pool);

    expect(res.result).toMatchObject({
      onboarded: true,
      repo: "o/r",
      running: 1,
      pr_ready: 2,
      memories: 5,
      auto_review: true,
      stale: false,
    });
  });

  it("marks stale=true when last_ingested_at is null", async () => {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({
        rows: [{ settings: {}, last_ingested_at: null }],
      })
      .mockResolvedValueOnce({ rows: [{ c: "0" }] })
      .mockResolvedValueOnce({ rows: [{ c: "0" }] })
      .mockResolvedValueOnce({ rows: [{ c: "0" }] });
    const res = await get(pool);

    expect(res.result).toMatchObject({
      onboarded: true,
      stale: true,
      auto_review: false,
    });
  });

  it("handles null settings and count rows missing", async () => {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({
        rows: [{ settings: null, last_ingested_at: new Date() }], // eslint-disable-line re-lint/no-nondeterministic-tests -- clock pinned for the file by useRateLimitSafeClock()
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const res = await get(pool);

    expect(res.result).toMatchObject({
      onboarded: true,
      running: 0,
      pr_ready: 0,
      memories: 0,
      auto_review: false,
    });
  });

  it("returns onboarded:false with error when a query throws", async () => {
    const pool = makePool();

    pool.query.mockRejectedValue(new Error("db gone"));
    const res = await get(pool);

    expect(res.result).toEqual({ onboarded: false, error: "db gone" });
  });

  it("returns 400 when repo is not owner/name", async () => {
    const res = await get(makePool(), "/api/repo-status?repo=notarepo");

    expect(res.statusCode).toBe(400);
  });

  it("answers last_webhook_at 2026-11-27T10:00:00.000Z, the newest github event of re-cinq/lore", async () => {
    const pool = makePool();

    pool.query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM lore.repos")) {
        return {
          rows: [
            { settings: { auto_review: true }, last_ingested_at: new Date() }, // eslint-disable-line re-lint/no-nondeterministic-tests -- clock pinned for the file by useRateLimitSafeClock()
          ],
        };
      }

      if (
        sql.includes("FROM pipeline.events WHERE source = 'github' AND repo")
      ) {
        return { rows: [{ at: new Date("2026-11-27T10:00:00Z") }] };
      }

      return { rows: [{ c: "1" }] };
    });
    const res = await get(pool, "/api/repo-status?repo=re-cinq/lore");

    expect(res.result).toMatchObject({
      onboarded: true,
      last_webhook_at: "2026-11-27T10:00:00.000Z",
    });
  });

  it("answers acme/app's onboarding check with ingestion passed by the ingest at 10:20, after the check at 10:00", async () => {
    const pool = makePool();
    const check = {
      status: "passed",
      detail: "Lore's webhook is in place (hook 7)",
    };
    const stored = {
      at: "2026-11-28T10:00:00.000Z",
      webhook: check,
      roundTrip: check,
      ingest: { started: ["lore-ingest.yml"], gaps: [] },
    };

    pool.query.mockImplementation(async (sql: string) =>
      sql.includes("FROM lore.repos")
        ? {
            rows: [
              {
                settings: { onboarding_validation: stored },
                last_ingested_at: new Date("2026-11-28T10:20:00Z"),
              },
            ],
          }
        : { rows: [{ c: "0" }] },
    );
    const res = await get(pool, "/api/repo-status?repo=acme/app");

    expect(res.result).toMatchObject({
      onboarding_validation: {
        at: "2026-11-28T10:00:00.000Z",
        webhook: check,
        roundTrip: check,
        ingestion: {
          status: "passed",
          detail: "The first ingest stored records at 2026-11-28T10:20:00.000Z",
        },
      },
    });
  });
});
