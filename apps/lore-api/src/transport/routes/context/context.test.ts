import { createHash } from "node:crypto";
import { metrics } from "@opentelemetry/api";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
  type DataPoint,
} from "@opentelemetry/sdk-metrics";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

vi.mock(
  "@re-cinq/lore-server-core/features/context/context-assembly.js",
  () => ({ assembleContext: vi.fn() }),
);

import { assembleContext } from "@re-cinq/lore-server-core/features/context/context-assembly.js";

const originalEnv = { ...process.env };
const CONVENTIONS = { header: "Conventions", tokens: 400, truncated: false };
const FIXED_NOW = new Date("2026-11-17T10:00:00.000Z");
const SHARED_REPOS = ["acme-corp/web", "re-cinq/shared-auth"];
const ORG_SESSIONS = [
  { token: "session-acme-ada", login: "ada", githubId: 101 },
  { token: "session-recinq-bob", login: "bob", githubId: 202 },
] as const;

function contextSessionPool(settings: Record<string, unknown>) {
  const pool = makePool();

  pool.query.mockImplementation(async (sql: unknown, params: unknown[] = []) =>
    answerContextSessionQuery(String(sql), params, settings),
  );

  return pool;
}

function answerContextSessionQuery(
  sql: string,
  params: unknown[],
  settings: Record<string, unknown>,
) {
  if (sql.includes("api_tokens SET last_used")) {
    return lookupContextSession(String(params[0]));
  }

  if (sql.includes("SELECT settings FROM lore.repos")) {
    return { rows: [{ settings }] };
  }

  return { rows: [] };
}

function lookupContextSession(tokenHash: string) {
  const member = ORG_SESSIONS.find(
    (entry) =>
      createHash("sha256").update(entry.token).digest("hex") === tokenHash,
  );

  if (!member) {
    return { rows: [] };
  }

  return {
    rows: [
      {
        id: `session-${member.login}`,
        scopes: ["read", "write", "task"],
        kind: "user",
        login: member.login,
        displayName: member.login,
        avatarUrl: null,
        repos: SHARED_REPOS,
        github_repo_ids: [],
        github_id: member.githubId,
        githubRepoId: null,
        membership_checked_at: FIXED_NOW,
        reposRefreshedAt: FIXED_NOW,
        encryptedTokens: null,
        startedAt: FIXED_NOW,
        expiresAt: null,
      },
    ],
  };
}

const get = (pool: unknown, url: string) =>
  buildServer(() => pool as any).inject({ method: "GET", url, headers: AUTH });
const post = (pool: unknown, payload: Record<string, unknown>) =>
  buildServer(() => pool as any).inject({
    method: "POST",
    url: "/api/context",
    payload,
    headers: AUTH,
  });

describe("GET /api/context", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("answers POST /api/context with a 20,000-character query the way the GET does, since a ticket's text does not fit a URL", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
    } as any);
    const pool = makePool();
    const query = "x".repeat(20_000);
    const res = await post(pool, {
      query,
      repo: "o/r",
      template: "implementation",
    });

    expect(res.result).toEqual({ text: "ctx", sections: [], builder: "off" });
    expect(vi.mocked(assembleContext).mock.calls[0]?.slice(0, 2)).toEqual([
      pool,
      query,
    ]);
  });

  it("returns assembled context when query + pool present", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [CONVENTIONS],
      template: "default",
    });
    const res = await get(makePool(), "/api/context?query=hi&repo=o/r");

    expect(res.result).toEqual({
      text: "ctx",
      sections: [CONVENTIONS],
      template: "default",
      builder: "off",
    });
  });

  it("passes debug=1 through and returns the trace in the envelope", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
      trace: [{ section: "repo", included: true }],
    } as any);
    const pool = makePool();
    const res = await get(pool, "/api/context?query=hi&debug=1&backend=utopia");

    expect(vi.mocked(assembleContext).mock.calls[0]).toEqual([
      pool,
      "hi",
      {
        templateName: "default",
        maxTokens: 8000,
        repo: undefined,
        agentId: undefined,
        crossRepo: false,
        debug: true,
        graph: null,
        backend: "utopia",
        knowledge: null,
        readableRepos: null,
      },
    ]);
    expect(res.result).toEqual({
      text: "ctx",
      sections: [],
      trace: [{ section: "repo", included: true }],
      builder: "off",
    });
  });

  it("forwards max_tokens, agent_id, and cross_repo through to assembleContext", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
    } as any);
    await get(
      makePool(),
      "/api/context?query=hi&repo=o/r&max_tokens=16000&agent_id=a-1&cross_repo=true",
    );
    const call = vi.mocked(assembleContext).mock.calls[0];

    expect(call[2]).toMatchObject({
      maxTokens: 16000,
      agentId: "a-1",
      crossRepo: true,
    });
  });

  it("keeps the 8000 default when max_tokens is absent or invalid", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
    } as any);
    await get(makePool(), "/api/context?query=hi&max_tokens=abc");
    expect(vi.mocked(assembleContext).mock.calls[0][2]?.maxTokens).toBe(8000);
  });

  it("falls back to 8000 when max_tokens exceeds the 128000 server cap", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
    } as any);
    await get(makePool(), "/api/context?query=hi&max_tokens=1000000");
    expect(vi.mocked(assembleContext).mock.calls[0][2]?.maxTokens).toBe(8000);
  });

  it("enables cross_repo from repo settings when the param is not set", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
    } as any);
    const pool = makePool();

    pool.query.mockResolvedValue({
      rows: [{ settings: { cross_repo: true } }],
    });
    await get(pool, "/api/context?query=hi&repo=o/r");
    expect(vi.mocked(assembleContext).mock.calls[0][2]?.crossRepo).toBe(true);
  });

  it("nulls text when assembleContext returns empty text", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "",
      sections: [],
    } as any);
    const res = await get(makePool(), "/api/context?query=hi");

    expect(res.result).toEqual({ text: null, sections: [], builder: "off" });
  });

  it("joins repo chunks when no query but repo + pool present", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({
      rows: [{ content: "A" }, { content: "B" }],
    });
    const res = await get(pool, "/api/context?repo=o/r");

    expect(res.result).toEqual({ text: "A\n\n---\n\nB", builder: "off" });
  });

  it("joins the no-query chunks from the repo's provisioned team schema", async () => {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({ rows: [{ team: "platform" }] })
      .mockResolvedValueOnce({ rows: [{ schema_name: "platform" }] })
      .mockResolvedValueOnce({ rows: [{ content: "A" }] });
    const res = await get(pool, "/api/context?repo=o/r");

    expect(pool.query.mock.calls[0][0]).toContain(
      "SELECT team FROM lore.repos",
    );
    expect(pool.query.mock.calls[2][0]).toContain("FROM platform.chunks");
    expect(res.result).toEqual({ text: "A", builder: "off" });
  });

  it("caps the no-query chunk join at max_tokens*4 chars — whole chunks kept until the budget is hit", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({
      rows: [
        { content: "a".repeat(3000) },
        { content: "b".repeat(3000) },
        { content: "c".repeat(3000) },
      ],
    });
    const res = await get(pool, "/api/context?repo=o/r&max_tokens=1000");
    const text = (res.result as { text: string }).text;

    expect(text).toBe("a".repeat(3000));
    expect(text.length).toBeLessThanOrEqual(4000);
  });

  it("no-query join respects the 8000-token default when max_tokens is absent", async () => {
    const pool = makePool();
    const bigChunk = "x".repeat(30000);

    pool.query.mockResolvedValue({
      rows: [{ content: bigChunk }, { content: bigChunk }],
    });
    const res = await get(pool, "/api/context?repo=o/r");

    expect((res.result as { text: string }).text).toBe(bigChunk);
  });

  it("nulls text when repo chunks are empty", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [] });
    const res = await get(pool, "/api/context?repo=o/r");

    expect(res.result).toEqual({ text: null, builder: "off" });
  });

  it("nulls text when neither query nor repo provided", async () => {
    const res = await get(makePool(), "/api/context");

    expect(res.result).toEqual({ text: null, builder: "off" });
  });

  it("returns 500 when assembleContext throws", async () => {
    vi.mocked(assembleContext).mockRejectedValue(new Error("ctx fail"));
    const res = await get(makePool(), "/api/context?query=hi");

    expect(res.statusCode).toBe(500);
  });

  it("accepts an unknown template and reports the resolved template", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
      template: "default",
    } as any);
    const res = await get(makePool(), "/api/context?query=hi&template=bogus");

    expect(res.statusCode).toBe(200);
    expect(res.result).toMatchObject({ template: "default" });
  });

  it("returns 400 for a backend of dgraph", async () => {
    const res = await get(makePool(), "/api/context?query=hi&backend=dgraph");

    expect(res.statusCode).toBe(400);
  });

  it("assembles from utopia when the request names backend=utopia over a repo set to both", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
      template: "default",
    });
    const pool = makePool();

    pool.query.mockResolvedValue({
      rows: [{ settings: { context_backend: "both" } }],
    });
    await get(pool, "/api/context?query=hi&repo=o/r&backend=utopia");

    expect(vi.mocked(assembleContext).mock.calls[0][2]?.backend).toBe("utopia");
  });

  it("assembles from both when the request names no backend and the repo's context_backend is both", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
      template: "default",
    });
    const pool = makePool();

    pool.query.mockResolvedValue({
      rows: [{ settings: { context_backend: "both" } }],
    });
    await get(pool, "/api/context?query=hi&repo=o/r");

    expect(vi.mocked(assembleContext).mock.calls[0][2]?.backend).toBe("both");
  });

  it("assembles from lore when neither the request nor the repo names a backend, on an install without Utopia", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
      template: "default",
    });
    delete process.env.UTOPIA_API_URL;
    delete process.env.UTOPIA_TOKEN;
    await get(makePool(), "/api/context?query=hi&repo=o/r");

    expect(vi.mocked(assembleContext).mock.calls[0][2]?.backend).toBe("lore");
  });

  it("assembles from utopia when neither the request nor the repo names a backend, on an install with Utopia", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
      template: "default",
    });
    process.env.UTOPIA_API_URL = "https://utopia.example";
    process.env.UTOPIA_TOKEN = "utp_pat_x";
    await get(makePool(), "/api/context?query=hi&repo=o/r");

    expect(vi.mocked(assembleContext).mock.calls[0][2]?.backend).toBe("utopia");
  });

  it("assembles from lore when the request names backend=lore-v2 and the settings page says off", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
      template: "default",
    });
    const pool = makePool();

    pool.query.mockResolvedValue({
      rows: [{ key: "context_llm_provider", value: "off" }],
    });
    const res = await get(
      pool,
      "/api/context?query=hi&repo=o/r&backend=lore-v2",
    );

    expect({
      status: res.statusCode,
      backend: vi.mocked(assembleContext).mock.calls[0]?.[2]?.backend,
      builder: (res.result as { builder?: string }).builder,
    }).toEqual({ status: 200, backend: "lore", builder: "off" });
  });

  it("answers builder off with the repo's stored context when the request carries no query", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [{ content: "stored" }] });
    const res = await get(pool, "/api/context?repo=o/r");

    expect(res.result).toEqual({ text: "stored", builder: "off" });
  });

  it("logs no builder line for backend=lore even when a model is named for context", async () => {
    process.env.LORE_CONTEXT_LLM_PROVIDER = "anthropic";
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
      template: "default",
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await get(makePool(), "/api/context?query=hi&repo=o/r&backend=lore");

    expect(
      log.mock.calls.filter(([line]) => String(line).includes("builder=")),
    ).toEqual([]);
  });

  it("returns identical cross-organization assembled context to sessions of two different connected organizations when acme-corp/web links re-cinq/shared-auth", async () => {
    vi.setSystemTime(FIXED_NOW);
    process.env.GITHUB_ORG = "re-cinq";
    process.env.GITHUB_ORGS = "re-cinq,acme-corp";
    delete process.env.UTOPIA_API_URL;
    delete process.env.UTOPIA_TOKEN;
    vi.mocked(assembleContext).mockResolvedValue({
      text: "cross-org ctx",
      sections: [CONVENTIONS],
      template: "default",
    });
    const pool = contextSessionPool({
      cross_repo: true,
      cross_repo_repos: ["re-cinq/shared-auth"],
    });
    const server = buildServer(() => pool as never);
    const acmeRes = await server.inject({
      method: "GET",
      url: "/api/context?query=oauth+handshake&repo=acme-corp/web",
      headers: { authorization: "Bearer session-acme-ada" },
    });
    const recinqRes = await server.inject({
      method: "GET",
      url: "/api/context?query=oauth+handshake&repo=acme-corp/web",
      headers: { authorization: "Bearer session-recinq-bob" },
    });

    expect({
      statuses: [acmeRes.statusCode, recinqRes.statusCode],
      acme: acmeRes.result,
      recinq: recinqRes.result,
      assemblyOptions: vi
        .mocked(assembleContext)
        .mock.calls.map(([, , opts]) => ({
          repo: opts?.repo,
          crossRepo: opts?.crossRepo,
          linkedRepos: opts?.linkedRepos,
          readableRepos: opts?.readableRepos,
        })),
    }).toEqual({
      statuses: [200, 200],
      acme: {
        text: "cross-org ctx",
        sections: [CONVENTIONS],
        template: "default",
        builder: "off",
      },
      recinq: {
        text: "cross-org ctx",
        sections: [CONVENTIONS],
        template: "default",
        builder: "off",
      },
      assemblyOptions: [
        {
          repo: "acme-corp/web",
          crossRepo: true,
          linkedRepos: ["re-cinq/shared-auth"],
          readableRepos: null,
        },
        {
          repo: "acme-corp/web",
          crossRepo: true,
          linkedRepos: ["re-cinq/shared-auth"],
          readableRepos: null,
        },
      ],
    });
  });
});

const reader = new PeriodicExportingMetricReader({
  exporter: new InMemoryMetricExporter(AggregationTemporality.DELTA),
  exportIntervalMillis: 60_000,
});

metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));

const assemblyCounts = async () => {
  const { resourceMetrics } = await reader.collect();

  return resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter(({ descriptor }) => descriptor.name === "lore.context.assembly")
    .flatMap((metric) => metric.dataPoints as Array<DataPoint<number>>)
    .map(({ attributes, value }) => ({ attributes, value }));
};

const traceKeeping = (source: string, tokens: number) => ({
  sections: [
    {
      source,
      included: true,
      items: [{ text: "x", tokens, source_path: "docs/a.md" }],
    },
  ],
});

describe("GET /api/context assembly report", () => {
  useRateLimitSafeClock();
  beforeEach(async () => {
    await reader.collect();
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("logs backend=utopia, repo o/r, template default, sections docs, tokens=120 and query hi for an assembly that kept one docs document", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
      trace: traceKeeping("docs", 120),
    } as any);
    await get(makePool(), "/api/context?query=hi&repo=o/r&backend=utopia");

    expect(log.mock.calls.map(([line]) => line)).toEqual([
      expect.stringMatching(
        /^\[context\] assembled backend=utopia repo=o\/r template=default sections=docs tokens=120 ms=\d+ query="hi"$/,
      ),
    ]);
  });

  it("counts an ok utopia assembly, then an empty one with no kept section", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.mocked(assembleContext).mockResolvedValueOnce({
      text: "ctx",
      trace: traceKeeping("docs", 5),
    } as any);
    vi.mocked(assembleContext).mockResolvedValueOnce({
      text: "",
      trace: { sections: [] },
    } as any);
    await get(makePool(), "/api/context?query=hi&repo=o/r&backend=utopia");
    await get(makePool(), "/api/context?query=hi&repo=o/r&backend=utopia");

    expect(await assemblyCounts()).toEqual([
      { attributes: { backend: "utopia", outcome: "ok" }, value: 1 },
      { attributes: { backend: "utopia", outcome: "empty" }, value: 1 },
    ]);
  });

  it("counts outcome=error and answers 500 when the assembly throws", async () => {
    vi.mocked(assembleContext).mockRejectedValue(new Error("utopia down"));
    const res = await get(
      makePool(),
      "/api/context?query=hi&repo=o/r&backend=utopia",
    );

    expect({
      status: res.statusCode,
      counts: (await assemblyCounts()).filter(
        ({ attributes }) => attributes.outcome === "error",
      ),
    }).toEqual({
      status: 500,
      counts: [
        { attributes: { backend: "utopia", outcome: "error" }, value: 1 },
      ],
    });
  });

  it("omits the trace from the response when debug is not set", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.mocked(assembleContext).mockResolvedValue({
      text: "ctx",
      sections: [],
      trace: traceKeeping("docs", 1),
    } as any);
    const res = await get(makePool(), "/api/context?query=hi");

    expect(res.result).toEqual({ text: "ctx", sections: [], builder: "off" });
  });
});
