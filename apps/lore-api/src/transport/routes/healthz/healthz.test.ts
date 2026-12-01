import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

vi.mock("@re-cinq/lore-server-core/platform/db.js", () => ({
  getHealthStatus: vi.fn(),
  isDbAvailable: vi.fn(),
  getQueryEmbedding: vi.fn(),
  embeddingReport: vi.fn(),
  embedderDegraded: vi.fn(),
}));

import {
  checkLlmHealth,
  resetLlmHealth,
} from "@re-cinq/lore-shared/llm/llm-health.js";
import {
  checkWebhookHealth,
  resetWebhookHealth,
} from "@re-cinq/lore-shared/webhook-health/webhook-health-check.js";
import { InMemoryWebhookActivity } from "@re-cinq/lore-shared/project/events/webhook-activity-memory.js";
import {
  getHealthStatus,
  embeddingReport,
  embedderDegraded,
} from "@re-cinq/lore-server-core/platform/db.js";

const HEALTHY_EMBEDDER = {
  lastOkAt: "2026-09-09T10:00:00.000Z",
  lastFailureAt: null,
  lastStatus: null,
  consecutiveFailures: 0,
};

const originalEnv = { ...process.env };
const inject = (pool: unknown, headers?: Record<string, string>) =>
  buildServer(() => pool as any).inject({
    method: "GET",
    url: "/healthz",
    headers,
  });

describe("GET /healthz", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    delete process.env.LORE_DB_HOST;
    vi.mocked(getHealthStatus).mockResolvedValue({ connected: true } as any);
    vi.mocked(embeddingReport).mockReturnValue(hybrid(HEALTHY_EMBEDDER));
    vi.mocked(embedderDegraded).mockReturnValue(false);
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("returns 200 {status:ok} unauthenticated when connected", async () => {
    const res = await inject(null);

    expect(res.statusCode).toBe(200);
    expect(res.result).toEqual({ status: "ok" });
  });

  it("returns 503 {status:error} when disconnected and LORE_DB_HOST set", async () => {
    process.env.LORE_DB_HOST = "db.internal";
    vi.mocked(getHealthStatus).mockResolvedValue({
      connected: false,
      chunk_count: null,
      reason: "connection failed",
    });
    const res = await inject(null);

    expect(res.statusCode).toBe(503);
    expect(res.result).toEqual({
      status: "error",
      reason: "connection failed",
    });
  });

  it("returns 200 ok when disconnected but no LORE_DB_HOST configured", async () => {
    vi.mocked(getHealthStatus).mockResolvedValue({ connected: false } as any);
    const res = await inject(null);

    expect(res.result).toEqual({ status: "ok" });
  });

  it("includes database + task stats when authenticated and connected", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [{ today: 3, pending: 2 }] });
    const res = await inject(pool, AUTH);

    expect(res.result).toMatchObject({
      status: "ok",
      database: { connected: true },
      tasks: { processed_today: 3, pending: 2 },
    });
  });

  it("returns status degraded with the embeddings block when the embedder has 3 consecutive failures", async () => {
    const pool = makePool();
    const failing = {
      lastOkAt: null,
      lastFailureAt: "2026-09-09T10:05:00.000Z",
      lastStatus: 403,
      consecutiveFailures: 3,
    };

    pool.query.mockResolvedValue({ rows: [{ today: 0, pending: 0 }] });
    vi.mocked(embeddingReport).mockReturnValue(hybrid(failing));
    vi.mocked(embedderDegraded).mockReturnValue(true);
    const res = await inject(pool, AUTH);

    expect({ code: res.statusCode, body: res.result }).toEqual({
      code: 200,
      body: {
        status: "degraded",
        database: { connected: true },
        embeddings: hybrid(failing),
        tasks: { processed_today: 0, pending: 0 },
      },
    });
  });

  it("falls back to zeroed task stats when the stats query throws", async () => {
    const pool = makePool();

    pool.query.mockRejectedValue(new Error("boom"));
    const res = await inject(pool, AUTH);

    expect((res.result as any).tasks).toEqual({
      processed_today: 0,
      pending: 0,
    });
  });

  it("reports zeroed task stats when authed and the stats query finds no rows", async () => {
    const res = await inject(makePool(), AUTH);

    expect(res.result).toMatchObject({
      tasks: { processed_today: 0, pending: 0 },
    });
  });

  it("zeroes task stats when the stats query returns no rows", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [] });
    const res = await inject(pool, AUTH);

    expect((res.result as any).tasks).toEqual({
      processed_today: 0,
      pending: 0,
    });
  });

  it("authenticates using the first value of a duplicated authorization header", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [{ today: 1, pending: 1 }] });
    const res = await inject(pool, {
      authorization: [AUTH.authorization, "Bearer bogus"] as unknown as string,
    });

    expect(res.result).toMatchObject({
      tasks: { processed_today: 1, pending: 1 },
    });
  });

  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/machine-callers-own-credentials/spec.md#FR-346
  it("answers only the bare status to the stations token, whose route list has no health route", async () => {
    const pool = makePool();

    process.env.LORE_STATION_TOKEN = "station-secret-token-value";
    pool.query.mockResolvedValue({ rows: [{ today: 3, pending: 2 }] });
    const res = await inject(pool, {
      authorization: "Bearer station-secret-token-value",
    });

    expect({ code: res.statusCode, body: res.result }).toEqual({
      code: 200,
      body: { status: "ok" },
    });
  });

  it("answers only the bare status to the gateway's own token, whose route list has no health route", async () => {
    const pool = makePool();

    process.env.LORE_GATEWAY_TOKEN = "gateway-own-secret-token-value";
    pool.query.mockResolvedValue({ rows: [{ today: 3, pending: 2 }] });
    const res = await inject(pool, {
      authorization: "Bearer gateway-own-secret-token-value",
    });

    expect({ code: res.statusCode, body: res.result }).toEqual({
      code: 200,
      body: { status: "ok" },
    });
  });

  it("answers the bare status when a client token's lookup throws", async () => {
    const pool = makePool();

    pool.query.mockRejectedValue(new Error("db down"));
    const res = await inject(pool, { authorization: "Bearer client-token" });

    expect(res.statusCode).toBe(200);
    expect(res.result).toEqual({ status: "ok" });
  });

  it("answers 200 degraded with the llm problem when LORE_LLM_PROVIDER is openai and LORE_FACT_MODEL is unset", async () => {
    await checkLlmHealth(
      {
        LORE_LLM_PROVIDER: "openai",
        OPENAI_API_KEY: "k",
        OPENAI_BASE_URL: "http://127.0.0.1:9",
      },
      [],
    );
    const res = await inject(null);

    resetLlmHealth();
    expect({ statusCode: res.statusCode, result: res.result }).toEqual({
      statusCode: 200,
      result: {
        status: "degraded",
        llm: {
          problems: [
            "LORE_FACT_MODEL is not set: the openai provider needs the model or deployment name",
          ],
        },
      },
    });
  });

  it("answers 200 degraded with the webhook problem when one repository is onboarded and GitHub sent nothing for 25 hours", async () => {
    const activity = new InMemoryWebhookActivity();

    activity.record({
      eventName: "github.push",
      source: "github",
      repo: "acme/api",
      capturedAt: new Date("2026-11-26T23:00:00Z"),
    });
    await checkWebhookHealth({
      activity,
      onboardedRepos: async () => 1,
      now: () => new Date("2026-11-28T00:00:00Z"),
    });
    const res = await inject(null);

    resetWebhookHealth();
    expect({ statusCode: res.statusCode, result: res.result }).toEqual({
      statusCode: 200,
      result: {
        status: "degraded",
        webhook: {
          problem:
            "no webhook from GitHub in the last 24 hours (the last arrived 2026-11-26T23:00:00.000Z) while 1 repository is onboarded: check the GitHub App's Recent deliveries",
        },
      },
    });
  });

  it("returns status ok and says search is by keywords when no embedder is configured", async () => {
    const pool = makePool();
    const keywordOnly = {
      lastOkAt: null,
      lastFailureAt: null,
      lastStatus: null,
      consecutiveFailures: 0,
      configured: false,
      mode: "keyword" as const,
    };

    pool.query.mockResolvedValue({ rows: [{ today: 0, pending: 0 }] });
    vi.mocked(embeddingReport).mockReturnValue(keywordOnly);
    const res = await inject(pool, AUTH);

    expect({ code: res.statusCode, body: res.result }).toEqual({
      code: 200,
      body: {
        status: "ok",
        database: { connected: true },
        embeddings: keywordOnly,
        tasks: { processed_today: 0, pending: 0 },
      },
    });
  });

  it("carries configured true and mode hybrid in the embeddings block of an install with an embedder", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [{ today: 0, pending: 0 }] });
    const res = await inject(pool, AUTH);

    expect((res.result as { embeddings: unknown }).embeddings).toEqual({
      ...HEALTHY_EMBEDDER,
      configured: true,
      mode: "hybrid",
    });
  });
});

function hybrid<Health extends object>(
  health: Health,
): Health & { configured: true; mode: "hybrid" } {
  return { ...health, configured: true, mode: "hybrid" };
}
