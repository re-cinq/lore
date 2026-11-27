import {
  generateKeyPairSync,
  sign as cryptoSign,
  type KeyObject,
} from "node:crypto";
import type { RequestRoute } from "@hapi/hapi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { setMemoryPool } from "@re-cinq/lore-server-core/work/memory/memory.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { buildServer } from "../../app/build-server.js";
import { FLOOR_VISIT } from "../../work/floor/floor-run.fixtures.js";

const BASE_NOW_MS = Date.parse("2026-11-26T00:00:00.000Z");
const FLOOR_URL = "http://floor.test";
const FLOOR_KEY = generateKeyPairSync("ed25519");
const FLOOR_JWK = {
  ...FLOOR_KEY.publicKey.export({ format: "jwk" }),
  kid: "floor-k1",
};
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface QueryHandler {
  matches: (sql: string) => boolean;
  rows: (params: unknown[] | undefined) => unknown[];
}

const ORG_WIDE_BEARER_ROUTES = new Set<string>([
  "GET /api/admin/repository-moves",
  "GET /api/openapi.json",
  "GET /api/docs",
  "GET /api/auth/me",
  "GET /api/auth/access",
  "POST /api/auth/logout",
  "POST /api/tokens",
  "GET /api/tokens",
  "DELETE /api/tokens",
  "* /api/tokens",
  "GET /api/shared-token/readiness",
  "GET /api/platform/llm-status",
  "GET /api/versions",
  "GET /api/service-versions",
  "POST /api/service-versions",
  "PUT /api/inbox/items/{item_id}/state",
  "POST /api/github/installations",
  "GET /api/github/installations",
  "GET /api/github/app-health",
  "GET /api/agent-definitions",
  "PUT /api/agent-definitions/{name}",
  "DELETE /api/agent-definitions/{name}",
  "GET /api/agent-definitions/usage",
  "GET /api/agent-definitions/activity",
  "GET /api/agent-definitions/presence",
  "GET /api/skill-definitions",
  "POST /api/skill-definitions",
  "PUT /api/skill-definitions/{name}",
  "DELETE /api/skill-definitions/{name}",
  "GET /api/settings",
  "PUT /api/settings",
  "GET /api/pack",
  "POST /api/pack/sync",
  "GET /api/pools",
  "GET /api/pools/{name}",
  "GET /api/usage",
  "GET /api/agent-stats",
  "GET /api/memory-audit",
  "POST /api/embeddings",
  "POST /api/spec-links/parse",
  "POST /api/utopia/memory",
  "POST /api/utopia/bases/restrict",
  "GET /api/job-runs/{id}",
  "GET /api/job-run-logs",
  "POST /api/ingest/reembed",
]);

describe("visit token single-repository context scope and organisation-wide route refusal (FR-089, FR-161)", () => {
  let clockOffsetMs = 0;

  beforeEach(() => {
    clockOffsetMs += 120_000;
    vi.useFakeTimers({
      now: BASE_NOW_MS + clockOffsetMs,
      toFake: ["Date"],
    });
    process.env.FLOOR_API_URL = FLOOR_URL;
    process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
    delete process.env.LORE_INGEST_TOKEN;
    delete process.env.OPENAI_API_KEY;
    delete process.env.UTOPIA_API_URL;
    delete process.env.LORE_WEBHOOK_URL;
    delete process.env.LORE_DB_HOST;
  });

  afterEach(() => {
    setPool(null as never);
    setMemoryPool(null as never);
    vi.useRealTimers();
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("scopes GET and POST /api/context with a visit token to the run's single repository, excluding memories, episodes, and linked cross-repo chunks from other repositories", async () => {
    const nowSec = Math.floor(Date.now() / 1000);

    globalThis.fetch = createFloorFetch("visit-ctx-acme", "run-acme");
    const harness = createLoreHarness([
      ACME_CROSS_REPO_SETTINGS,
      REPO_SCOPED_CHUNKS,
      REPO_SCOPED_MEMORIES,
      REPO_SCOPED_FACTS,
    ]);
    const token = signVisitToken("visit-ctx-acme", "context:read", nowSec);

    const getRes = await harness.call(
      "GET",
      "/api/context?repo=acme/app&query=auth&cross_repo=true&backend=lore",
      token,
    );
    const postRes = await harness.call("POST", "/api/context", token, {
      repo: "acme/app",
      query: "auth",
      cross_repo: true,
      backend: "lore",
    });

    expect({
      getStatus: getRes.statusCode,
      postStatus: postRes.statusCode,
      getLeakedOtherRepo: getRes.payload.includes("other/secret"),
      postLeakedOtherRepo: postRes.payload.includes("other/secret"),
      getHasOwnRepo: getRes.payload.includes("acme/app"),
      postHasOwnRepo: postRes.payload.includes("acme/app"),
    }).toEqual({
      getStatus: 200,
      postStatus: 200,
      getLeakedOtherRepo: false,
      postLeakedOtherRepo: false,
      getHasOwnRepo: true,
      postHasOwnRepo: true,
    });
  });

  it("scopes POST /api/memory search with a visit token to the run's single repository, excluding memories and facts from other repositories", async () => {
    const nowSec = Math.floor(Date.now() / 1000);

    globalThis.fetch = createFloorFetch("visit-mem-acme", "run-acme");
    const harness = createLoreHarness([
      REPO_SCOPED_MEMORIES,
      REPO_SCOPED_FACTS,
    ]);
    const token = signVisitToken("visit-mem-acme", "context:write", nowSec);

    const res = await harness.call("POST", "/api/memory", token, {
      action: "search",
      query: "auth",
      repo: "acme/app",
      backend: "lore",
    });
    const hits = JSON.parse(res.payload) as Array<{ value?: string }>;
    const values = hits.map((hit) => hit.value ?? "");

    expect({
      statusCode: res.statusCode,
      leakedOtherRepo: values.filter((v) => v.includes("other/secret")),
      ownSeen: values.some((v) => v.includes("acme/app")),
    }).toEqual({
      statusCode: 200,
      leakedOtherRepo: [],
      ownSeen: true,
    });
  });

  it("refuses a visit token on every bearer-guarded organisation-wide route outside /api/episode and withholds authenticated org health on GET /healthz", async () => {
    const nowSec = Math.floor(Date.now() / 1000);

    globalThis.fetch = createFloorFetch("visit-org-acme", "run-acme");
    const harness = createLoreHarness([HEALTHZ_TASK_STATS]);
    const token = signVisitToken(
      "visit-org-acme",
      "context:read context:write admin task write read",
      nowSec,
    );
    const orgRoutes = orgWideBearerRoutes(harness.server.table());
    const outcomes = await probeRoutes(orgRoutes, harness.call, token);
    const non403 = outcomes.filter((outcome) => outcome.statusCode !== 403);
    const mutations = harness.sqlCalls.filter(isMutationOutsideTokens);
    const healthz = await harness.call("GET", "/healthz", token);
    const healthzBody = JSON.parse(healthz.payload) as Record<string, unknown>;

    expect({
      probedRoutes: orgRoutes.length > 0,
      non403,
      mutations,
      healthzStatus: healthz.statusCode,
      extraHealthFields: Object.keys(healthzBody).filter(
        (key) => key !== "status",
      ),
    }).toEqual({
      probedRoutes: true,
      non403: [],
      mutations: [],
      healthzStatus: 200,
      extraHealthFields: [],
    });
  });

  it("withholds authenticated org health on GET /healthz from a visit token signed by a key the floor does not publish", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const forgerKey = generateKeyPairSync("ed25519");

    globalThis.fetch = createFloorFetch("visit-forged", "run-acme");
    const harness = createLoreHarness([HEALTHZ_TASK_STATS]);
    const forged = signToken(
      {
        sub: "visit-forged",
        run: "run-acme",
        repo: "github.com/acme/app",
        scope: "context:read context:write admin read",
        exp: nowSec + 600,
        iat: nowSec,
        iss: FLOOR_URL,
        aud: "lore",
      },
      forgerKey.privateKey,
      FLOOR_JWK.kid,
    );
    const res = await harness.call("GET", "/healthz", forged);
    const body = JSON.parse(res.payload) as Record<string, unknown>;

    expect({
      statusCode: res.statusCode,
      extraHealthFields: Object.keys(body).filter((key) => key !== "status"),
    }).toEqual({ statusCode: 200, extraHealthFields: [] });
  });

  it("withholds authenticated org health on GET /healthz from a visit token when the floor cannot be reached to verify it", async () => {
    const nowSec = Math.floor(Date.now() / 1000);

    globalThis.fetch = (async () => {
      throw new Error("floor unreachable");
    }) as typeof fetch;
    const harness = createLoreHarness([HEALTHZ_TASK_STATS]);
    const token = signVisitToken("visit-floor-down", "admin read", nowSec);
    const res = await harness.call("GET", "/healthz", token);
    const body = JSON.parse(res.payload) as Record<string, unknown>;

    expect({
      statusCode: res.statusCode,
      extraHealthFields: Object.keys(body).filter((key) => key !== "status"),
    }).toEqual({ statusCode: 200, extraHealthFields: [] });
  });

  it("refuses a visit token with 403 on every run route that targets another run, and writes nothing", async () => {
    const nowSec = Math.floor(Date.now() / 1000);

    globalThis.fetch = createFloorFetch("visit-run-acme", "run-acme");
    const harness = createLoreHarness();
    const token = signVisitToken(
      "visit-run-acme",
      "context:read context:write admin task write read",
      nowSec,
    );
    const runRoutes = harness.server
      .table()
      .filter((route) => RUN_ROUTE_PREFIX.test(route.path));
    const outcomes: Array<{ route: string; statusCode: number }> = [];

    for (const route of runRoutes) {
      const res = await harness.call(
        methodFor(route),
        otherRunPath(route.path),
        token,
        {},
      );

      outcomes.push({ route: routeKey(route), statusCode: res.statusCode });
    }

    expect({
      probedRoutes: runRoutes.length > 0,
      non403: outcomes.filter((outcome) => outcome.statusCode !== 403),
      mutations: harness.sqlCalls.filter(isMutationOutsideTokens),
    }).toEqual({ probedRoutes: true, non403: [], mutations: [] });
  });
});

const RUN_ROUTE_PREFIX =
  /^\/api\/(assembly-runs|assembly-lines|floor-runs|visits)\/|^\/api\/plans\/.*\/run/;

function otherRunPath(routePath: string): string {
  return routePath.replace(/\{[^}]+\}/g, "run-other");
}

function orgWideBearerRoutes(routes: RequestRoute[]): RequestRoute[] {
  return routes.filter(
    (route) =>
      Boolean(route.settings.auth?.strategies?.includes("bearer-scope")) &&
      ORG_WIDE_BEARER_ROUTES.has(routeKey(route)),
  );
}

async function probeRoutes(
  routes: RequestRoute[],
  call: ReturnType<typeof createLoreHarness>["call"],
  token: string,
): Promise<Array<{ route: string; statusCode: number }>> {
  const outcomes: Array<{ route: string; statusCode: number }> = [];

  for (const route of routes) {
    const method = methodFor(route);
    const res = await call(method, concretePath(route.path), token);

    outcomes.push({ route: routeKey(route), statusCode: res.statusCode });
  }

  return outcomes;
}

function methodFor(route: RequestRoute): HttpMethod {
  const upper = route.method.toUpperCase();

  return upper === "*" ? "PATCH" : (upper as HttpMethod);
}

function routeKey(route: RequestRoute): string {
  return `${route.method.toUpperCase()} ${route.path}`;
}

function concretePath(routePath: string): string {
  return routePath
    .replace("{item_id}", "item-1")
    .replace("{name}", "coder")
    .replace("{id}", "0f3c2a2e-6b1a-4c5e-9d2f-1a2b3c4d5e6f");
}

function isMutationOutsideTokens(sql: string): boolean {
  return (
    /\b(INSERT|UPDATE|DELETE)\b/i.test(sql) &&
    !sql.includes("pipeline.api_tokens")
  );
}

function signVisitToken(
  visitId: string,
  scope: string,
  nowSec: number,
): string {
  return signToken(
    {
      sub: visitId,
      run: "run-acme",
      repo: "github.com/acme/app",
      scope,
      exp: nowSec + 600,
      iat: nowSec,
      iss: FLOOR_URL,
      aud: "lore",
    },
    FLOOR_KEY.privateKey,
    FLOOR_JWK.kid,
  );
}

function signToken(
  claims: Record<string, unknown>,
  privateKey: KeyObject,
  kid: string,
): string {
  const header = base64urlJson({ alg: "EdDSA", typ: "JWT", kid });
  const payload = base64urlJson(claims);
  const input = `${header}.${payload}`;
  const signature = cryptoSign(null, Buffer.from(input), privateKey).toString(
    "base64url",
  );

  return `${input}.${signature}`;
}

function base64urlJson(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function createFloorFetch(visitId: string, runId: string): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const parsed = new URL(
      typeof input === "string" ? input : input.toString(),
    );

    enforceTrue(
      parsed.origin === FLOOR_URL,
      Error,
      `unexpected fetch origin ${parsed.origin}`,
    );

    if (parsed.pathname === "/.well-known/jwks.json") {
      return jsonResponse({ keys: [FLOOR_JWK] });
    }

    if (parsed.pathname === `/station-runs/${visitId}`) {
      return jsonResponse({
        ...FLOOR_VISIT,
        id: visitId,
        runId,
        nodeId: "implement",
        report: null,
        finishedAt: null,
        agentSettings: null,
        cost: null,
      });
    }

    return jsonResponse({ error: "not found" }, 404);
  }) as typeof fetch;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createLoreHarness(extraHandlers: readonly QueryHandler[] = []) {
  const pool = makePool();
  const sqlCalls: string[] = [];

  pool.query.mockImplementation((rawSql: string, params?: unknown[]) => {
    const sql = String(rawSql);

    sqlCalls.push(sql);

    return Promise.resolve({
      rows: queryRowsFor(sql, params, extraHandlers),
    });
  });
  Object.assign(pool, {
    connect: async () => ({
      query: pool.query,
      release: () => undefined,
    }),
  });
  setPool(pool as never);
  setMemoryPool(pool as never);

  const server = buildServer(() => pool as never);

  return {
    server,
    sqlCalls,
    call: (method: HttpMethod, url: string, token: string, payload?: object) =>
      server.inject({
        method,
        url,
        payload,
        headers: { authorization: `Bearer ${token}` },
      }),
  };
}

const MEMORIES_DATA = [
  {
    id: "mem-acme",
    key: "acme/auth-note",
    value: "acme/app auth memory",
    agent_id: "coder",
    repo: "acme/app",
    kw_rank: "1",
  },
  {
    id: "mem-secret",
    key: "secret/auth-note",
    value: "other/secret private auth memory",
    agent_id: "coder",
    repo: "other/secret",
    kw_rank: "2",
  },
];

const FACTS_DATA = [
  {
    id: "fact-acme",
    key: "session:acme/app#1",
    value: "acme/app episode auth detail",
    agent_id: "coder",
    source: "episode",
    confidence: "high",
    repo: "acme/app",
    kw_rank: "1",
  },
  {
    id: "fact-secret",
    key: "session:other/secret#9",
    value: "other/secret private episode auth detail",
    agent_id: "coder",
    source: "episode",
    confidence: "high",
    repo: "other/secret",
    kw_rank: "2",
  },
];

const ACME_CROSS_REPO_SETTINGS: QueryHandler = {
  matches: (sql) =>
    sql.includes("SELECT settings FROM lore.repos WHERE full_name = $1"),
  rows: (params) =>
    String(params?.[0] ?? "").toLowerCase() === "acme/app"
      ? [
          {
            settings: {
              context_backend: "lore",
              cross_repo: true,
              cross_repo_repos: ["other/secret"],
            },
          },
        ]
      : [],
};

const REPO_SCOPED_CHUNKS: QueryHandler = {
  matches: (sql) => sql.includes(".chunks") && sql.includes("WHERE repo = $1"),
  rows: (params) => {
    const repo = String(params?.[0] ?? "").toLowerCase();

    if (repo === "acme/app") {
      return [
        {
          content: "acme/app auth chunk",
          file_path: "docs/auth.md",
          content_type: "doc",
          ingested_at: "2026-11-26T00:00:00.000Z",
          score: 1,
          content_hash: "h-acme",
        },
      ];
    }

    if (repo === "other/secret") {
      return [
        {
          content: "other/secret linked auth chunk",
          file_path: "docs/secret.md",
          content_type: "doc",
          ingested_at: "2026-11-26T00:00:00.000Z",
          score: 1,
          content_hash: "h-secret",
        },
      ];
    }

    return [];
  },
};

const REPO_SCOPED_MEMORIES: QueryHandler = {
  matches: (sql) => sql.includes("FROM memory.memories m"),
  rows: (params) => {
    const scope = params?.[3] as string[] | null | undefined;

    return MEMORIES_DATA.filter(
      (row) => !scope || scope.includes(row.repo.toLowerCase()),
    ).map((row) => ({ ...row, source: "memory" }));
  },
};

const REPO_SCOPED_FACTS: QueryHandler = {
  matches: (sql) => sql.includes("FROM memory.facts f"),
  rows: (params) => {
    const scope = params?.[4] as string[] | null | undefined;
    const sources = params?.[3] as string[] | null | undefined;

    return FACTS_DATA.filter(
      (row) =>
        repoAllowed(scope, row.repo) && sourceAllowed(sources, row.source),
    );
  },
};

function repoAllowed(
  scope: string[] | null | undefined,
  repo: string,
): boolean {
  return !scope || scope.includes(repo.toLowerCase());
}

function sourceAllowed(
  sources: string[] | null | undefined,
  source: string,
): boolean {
  return !sources || sources.includes(source);
}

const HEALTHZ_TASK_STATS: QueryHandler = {
  matches: (sql) => sql.includes("FROM pipeline.tasks"),
  rows: () => [{ today: 7, pending: 4 }],
};

const QUERY_HANDLERS: readonly QueryHandler[] = [
  {
    matches: (sql) =>
      sql.includes("lore.run_starts") && sql.includes("lore.repos"),
    rows: (params) =>
      String(params?.[0] ?? "") === "run-acme"
        ? [{ full_name: "acme/app", github_repo_id: "42", run_id: "run-acme" }]
        : [],
  },
  {
    matches: (sql) => sql.includes("FROM lore.repos"),
    rows: (params) => repoRowsFor(params),
  },
  {
    matches: (sql) => sql.includes("information_schema.schemata"),
    rows: () => [{ schema_name: "platform" }],
  },
  {
    matches: (sql) => sql.includes("FROM org_shared.chunks"),
    rows: () => [{ cnt: 12 }],
  },
  {
    matches: (sql) => sql.includes("SELECT 1"),
    rows: () => [{ "?column?": 1 }],
  },
];

function queryRowsFor(
  sql: string,
  params: unknown[] | undefined,
  extraHandlers: readonly QueryHandler[] = [],
): unknown[] {
  const matched = [...extraHandlers, ...QUERY_HANDLERS].find((handler) =>
    handler.matches(sql),
  );

  return matched ? matched.rows(params) : [];
}

const ACME_REPO_ROW = {
  id: "r-acme",
  owner: "acme",
  name: "app",
  full_name: "acme/app",
  team: "platform",
  github_id: "42",
  onboarded_at: new Date("2026-11-18T00:00:00Z"),
  last_ingested_at: "2026-11-18T00:00:00Z",
  onboarding_pr_url: null,
  onboarding_pr_merged: false,
  settings: { context_backend: "lore" },
  outcome_stats: null,
};

const SECRET_REPO_ROW = {
  ...ACME_REPO_ROW,
  id: "r-secret",
  owner: "other",
  name: "secret",
  full_name: "other/secret",
  github_id: "99",
};

const REPO_ROWS_BY_KEY: Readonly<Record<string, unknown[] | undefined>> = {
  "42": [ACME_REPO_ROW],
  "acme/app": [ACME_REPO_ROW],
  "99": [SECRET_REPO_ROW],
  "other/secret": [SECRET_REPO_ROW],
};

function repoRowsFor(params: unknown[] | undefined): unknown[] {
  const key = String(params?.[0] ?? "").toLowerCase();

  return REPO_ROWS_BY_KEY[key] ?? [];
}
