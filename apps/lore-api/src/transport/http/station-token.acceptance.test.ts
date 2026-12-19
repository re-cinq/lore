import { generateKeyPairSync } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { RequestRoute } from "@hapi/hapi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import {
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../app/build-server.js";

const originalEnv = { ...process.env };

const STATION_TOKEN = "station-secret-token-value";
const INGEST_TOKEN = "ingest-secret-token-value";
const REPO_ROOT = path.resolve(
  fileURLToPath(new URL("../../../../..", import.meta.url)),
);
const STATIONS_SRC = path.join(REPO_ROOT, "apps/stations/src");

const APP_PRIVATE_KEY = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface RouteProbe {
  url: string;
  payload?: object;
}

const STATION_EXACT_ALLOWLIST = new Set<string>([
  "POST /api/pack/sync",
  "POST /api/session-summary",
  "POST /api/context",
  "GET /api/versions",
  "GET /api/github/installations",
  "POST /api/utopia/memory",
  "POST /api/repos/{owner}/{repo}/webhook/ensure",
  "POST /api/repos/{owner}/{repo}/onboarding/webhook",
  "POST /api/repos/{owner}/{repo}/onboarding/validate",
  "POST /api/repos/{owner}/{repo}/utopia/tracker",
  "POST /api/repos/{owner}/{repo}/utopia/releases",
  "POST /api/repos/{owner}/{repo}/utopia/commits",
  "POST /api/repos/{owner}/{repo}/utopia/backfill",
  "POST /api/repos/{owner}/{repo}/ci-token",
  "POST /api/repos/{owner}/{repo}/reconcile",
  "POST /api/repos/{owner}/{repo}/pack/check",
  "POST /api/repos/{owner}/{repo}/pack/sync",
  "GET /api/repos/{owner}/{repo}/tickets/search",
  "GET /api/repos/{owner}/{repo}/trace/{kind}",
]);

const PLAN_ID = "0f3c2a2e-6b1a-4c5e-9d2f-1a2b3c4d5e6f";

const ROUTE_PROBE_OVERRIDES: Record<string, RouteProbe> = {
  "POST /api/repos/{owner}/{repo}/pack/check": {
    url: "/api/repos/acme/app/pack/check",
    payload: { pull_number: 7 },
  },
  "POST /api/repos/{owner}/{repo}/onboarding/validate": {
    url: "/api/repos/acme/app/onboarding/validate",
    payload: { ingest: { started: [], gaps: [] } },
  },
  "POST /api/session-summary": {
    url: "/api/session-summary",
    payload: { repo: "acme/app", session_log: "station summary" },
  },
  "POST /api/context": {
    url: "/api/context",
    payload: { repo: "acme/app", query: "auth" },
  },
  "GET /api/repos/{owner}/{repo}/tickets/search": {
    url: "/api/repos/acme/app/tickets/search?query=auth",
  },
  "GET /api/repos/{owner}/{repo}/trace/{kind}": {
    url: "/api/repos/acme/app/trace/document?path=specs/a/spec.md",
  },
  "POST /api/plans": {
    url: "/api/plans",
    payload: {
      repo: "acme/app",
      title: "Plan",
      type: "feature",
      createdBy: "stations",
    },
  },
  "POST /api/plans/{planId}/approve": {
    url: `/api/plans/${PLAN_ID}/approve`,
    payload: { approvedBy: "stations" },
  },
  "POST /api/plans/{planId}/reopen": {
    url: `/api/plans/${PLAN_ID}/reopen`,
    payload: {},
  },
  "POST /api/plans/{planId}/agent-edits": {
    url: `/api/plans/${PLAN_ID}/agent-edits`,
    payload: { actor: "stations", ops: [] },
  },
  "POST /api/plans/{planId}/refine-done": {
    url: `/api/plans/${PLAN_ID}/refine-done`,
    payload: { slot: "scope", uses: { questions: [], comments: [] } },
  },
  "POST /api/plans/{planId}/agent-presence": {
    url: `/api/plans/${PLAN_ID}/agent-presence`,
    payload: { user: { name: "stations", color: "#000" } },
  },
  "POST /api/plans/{planId}/agent-editing": {
    url: `/api/plans/${PLAN_ID}/agent-editing`,
    payload: { slot: "scope" },
  },
  "POST /api/plans/{planId}/proposals": {
    url: `/api/plans/${PLAN_ID}/proposals`,
    payload: { actor: "stations", slot: "scope", baseHash: "abc", ops: [] },
  },
  "POST /api/plans/{id}/agent-file": {
    url: `/api/plans/${PLAN_ID}/agent-file`,
    payload: { actor: "stations", markdown: "# Plan", refine: null },
  },
  "POST /api/plans/{id}/refine-failed": {
    url: `/api/plans/${PLAN_ID}/refine-failed`,
    payload: { slot: "scope", reason: "failed" },
  },
  "POST /api/plans/{id}/refine-settled": {
    url: `/api/plans/${PLAN_ID}/refine-settled`,
    payload: { outcome: "success" },
  },
  "POST /api/plans/{id}/author-waiting": {
    url: `/api/plans/${PLAN_ID}/author-waiting`,
    payload: {},
  },
  "POST /api/plans/{id}/story": {
    url: `/api/plans/${PLAN_ID}/story`,
    payload: { issueNumber: 1, setBy: "stations" },
  },
};

const SHARED_HELPER_ROUTES: Record<string, string> = {
  searchTicketsOverHttp: "GET /api/repos/{owner}/{repo}/tickets/search",
};

const STATION_PROJECT_PORT_ROUTES: Record<string, string> = {
  "trace.document": "GET /api/repos/{owner}/{repo}/trace/{kind}",
  "issues.list": "GET /api/repos/{owner}/{repo}/issues",
  "issues.listLabels": "GET /api/repos/{owner}/{repo}/labels",
  "issues.create": "POST /api/repos/{owner}/{repo}/issues",
  "issues.addSubIssue":
    "POST /api/repos/{owner}/{repo}/issues/{number}/sub-issues",
  "issues.update": "PATCH /api/repos/{owner}/{repo}/issues/{number}",
  "repo.createBranch": "POST /api/repos/{owner}/{repo}/branches",
  "repo.commitFile": "POST /api/repos/{owner}/{repo}/commit",
  "pulls.open": "POST /api/repos/{owner}/{repo}/pulls",
  "pulls.ciConclusion": "GET /api/repos/{owner}/{repo}/ci-conclusion",
  "settings.isOnboarded": "GET /api/repos/{owner}/{repo}/onboarded",
  "tasks.create": "POST /api/repos/{owner}/{repo}/tasks",
};

describe("stations token authentication and route allowlist (FR-100, FR-344, FR-345, FR-346, FR-347)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_STATION_TOKEN = STATION_TOKEN;
    process.env.LORE_INGEST_TOKEN = INGEST_TOKEN;
    process.env.GITHUB_APP_ID = "999";
    process.env.GITHUB_APP_PRIVATE_KEY = APP_PRIVATE_KEY;
    process.env.GITHUB_APP_INSTALLATION_ID = "12345";
    delete process.env.LORE_DGRAPH_HTTP;
    delete process.env.UTOPIA_API_URL;
    delete process.env.LORE_WEBHOOK_URL;
    delete process.env.LORE_WEBHOOK_SECRET;
    delete process.env.LORE_PACK_REPO;
    delete process.env.GITHUB_ORG;
  });

  afterEach(() => {
    setPool(null as never);
    process.env = { ...originalEnv };
  });

  it("authenticates LORE_STATION_TOKEN as a dedicated stations token kind without LORE_INGEST_TOKEN or a database row, and rejects missing, wrong, or prefix tokens with 401", async () => {
    const { call, sqlCalls } = createLoreServer();
    const outcomes = await probeAuthVariants(call, sqlCalls);

    expect(outcomes).toEqual({
      withoutIngest: 200,
      withIngest: 200,
      stationTokenTableLookups: [],
      extended: 401,
      prefix: 401,
      anonymous: 401,
      whenConfiguredOff: 401,
    });
  });

  it("accepts LORE_STATION_TOKEN on every route of the stations allowlist, each with the scope that route declares", async () => {
    const { server, call } = createLoreServer();
    const allowlisted = allowlistedRoutes(server.table());
    const missingFromServer = missingAllowlistRoutes(allowlisted);
    const missingScopes = allowlisted
      .filter((route) => !declaredScopeFor(route))
      .map(routeKey);
    const outcomes = await probeRoutes(allowlisted, call, STATION_TOKEN);
    const refused = outcomes.filter(
      (outcome) => outcome.statusCode === 401 || outcome.statusCode === 403,
    );

    expect({
      missingFromServer,
      missingScopes,
      refused,
    }).toEqual({
      missingFromServer: [],
      missingScopes: [],
      refused: [],
    });
  });

  it("refuses LORE_STATION_TOKEN with 403 on every bearer-guarded route outside the stations allowlist", async () => {
    const { server, call, sqlCalls } = createLoreServer();
    const outsideAllowlist = bearerRoutesOutsideAllowlist(server.table());
    const outcomes = await probeRoutes(outsideAllowlist, call, STATION_TOKEN);
    const allowedOrErrored = outcomes.filter(
      (outcome) => outcome.statusCode !== 403,
    );
    const mutations = sqlCalls.filter(isMutationOutsideTokens);

    expect({
      probedCount: outsideAllowlist.length > 0,
      allowedOrErrored,
      mutations,
    }).toEqual({
      probedCount: true,
      allowedOrErrored: [],
      mutations: [],
    });
  });

  it("covers every lore-api route called directly or through shared helpers by apps/stations/src", async () => {
    const { server, call } = createLoreServer();
    const serverRoutesByKey = new Map(
      server.table().map((route) => [routeKey(route), route]),
    );
    const discoveredKeys = discoverStationsApiRoutes();
    const unknownToServer = discoveredKeys.filter(
      (key) => !serverRoutesByKey.has(key),
    );
    const routesToProbe = discoveredKeys
      .map((key) => serverRoutesByKey.get(key))
      .filter((route): route is RequestRoute => Boolean(route));
    const outcomes = await probeRoutes(routesToProbe, call, STATION_TOKEN);
    const refused = outcomes.filter(
      (outcome) => outcome.statusCode === 401 || outcome.statusCode === 403,
    );

    expect({
      discoveredCount: discoveredKeys.length > 0,
      unknownToServer,
      refused,
    }).toEqual({
      discoveredCount: true,
      unknownToServer: [],
      refused: [],
    });
  });
});

function allowlistedRoutes(routes: RequestRoute[]): RequestRoute[] {
  return routes.filter((route) => isStationAllowedRoute(route));
}

async function probeAuthVariants(
  call: ReturnType<typeof createLoreServer>["call"],
  sqlCalls: string[],
) {
  delete process.env.LORE_INGEST_TOKEN;
  const withoutIngest = await call("GET", "/api/versions", STATION_TOKEN);

  process.env.LORE_INGEST_TOKEN = INGEST_TOKEN;
  const withIngest = await call("GET", "/api/versions", STATION_TOKEN);
  const stationTokenTableLookups = sqlCalls.filter((sql) =>
    sql.includes("pipeline.api_tokens"),
  );
  const rejected = await probeRejectedVariants(call);

  return {
    withoutIngest: withoutIngest.statusCode,
    withIngest: withIngest.statusCode,
    stationTokenTableLookups,
    ...rejected,
  };
}

async function probeRejectedVariants(
  call: ReturnType<typeof createLoreServer>["call"],
) {
  const extended = await call("GET", "/api/versions", `${STATION_TOKEN}x`);
  const prefix = await call("GET", "/api/versions", STATION_TOKEN.slice(0, -1));
  const anonymous = await call("GET", "/api/versions");

  delete process.env.LORE_STATION_TOKEN;
  const whenConfiguredOff = await call("GET", "/api/versions", STATION_TOKEN);

  return {
    extended: extended.statusCode,
    prefix: prefix.statusCode,
    anonymous: anonymous.statusCode,
    whenConfiguredOff: whenConfiguredOff.statusCode,
  };
}

function bearerRoutesOutsideAllowlist(routes: RequestRoute[]): RequestRoute[] {
  return routes.filter(
    (route) =>
      Boolean(route.settings.auth?.strategies?.includes("bearer-scope")) &&
      !isStationAllowedRoute(route),
  );
}

function isStationAllowedRoute(route: RequestRoute): boolean {
  return (
    isPlanRoute(route.path) || STATION_EXACT_ALLOWLIST.has(routeKey(route))
  );
}

function isPlanRoute(routePath: string): boolean {
  return routePath === "/api/plans" || routePath.startsWith("/api/plans/");
}

function missingAllowlistRoutes(allowlisted: RequestRoute[]): string[] {
  const present = new Set(allowlisted.map(routeKey));

  return [...STATION_EXACT_ALLOWLIST].filter((key) => !present.has(key)).sort();
}

function declaredScopeFor(route: RequestRoute): string | undefined {
  if (isPlanRoute(route.path)) {
    return route.method.toUpperCase() === "GET" ? "read" : "write";
  }

  const plugins = route.settings.plugins as Record<
    string,
    { scope?: string } | undefined
  >;

  return plugins["bearer-scope"]?.scope;
}

const PROBES_BEFORE_THE_RATE_BUCKET_FILLS = 150;

async function probeRoutes(
  routes: RequestRoute[],
  call: ReturnType<typeof createLoreServer>["call"],
  token: string,
): Promise<Array<{ route: string; statusCode: number }>> {
  const outcomes: Array<{ route: string; statusCode: number }> = [];

  for (const route of routes) {
    const probe = probeFor(route);
    const method = methodFor(route);

    if (
      outcomes.length % PROBES_BEFORE_THE_RATE_BUCKET_FILLS ===
      PROBES_BEFORE_THE_RATE_BUCKET_FILLS - 1
    ) {
      vi.setSystemTime(Date.now() + 120_000);
    }
    const response = await call(method, probe.url, token, probe.payload);

    outcomes.push({ route: routeKey(route), statusCode: response.statusCode });
  }

  return outcomes;
}

function methodFor(route: RequestRoute): HttpMethod {
  const upper = route.method.toUpperCase();

  return upper === "*" ? "PATCH" : (upper as HttpMethod);
}

function probeFor(route: RequestRoute): RouteProbe {
  const override = ROUTE_PROBE_OVERRIDES[routeKey(route)];

  if (override) {
    return override;
  }

  return { url: concretePath(route.path) };
}

function concretePath(routePath: string): string {
  return routePath
    .replace("{owner}", "acme")
    .replace("{repo}", "app")
    .replace("{planId}", PLAN_ID)
    .replace("{id}", PLAN_ID)
    .replace("{number}", "1")
    .replace("{job_id}", "101")
    .replace("{issue}", "1")
    .replace("{item_id}", "item-1")
    .replace("{week}", "2026-W47")
    .replace("{key}", "implementation")
    .replace("{name?}", "coder")
    .replace("{name}", "coder")
    .replace("{node}", "coder")
    .replace("{visitId}", "v1")
    .replace("{hash}", `sha256-${"a".repeat(64)}`)
    .replace("{kind}", "specs")
    .replace("{artifact*}", "index.js");
}

function routeKey(route: RequestRoute): string {
  return `${route.method.toUpperCase()} ${route.path}`;
}

function discoverStationsApiRoutes(): string[] {
  const files = stationCallerFiles(STATIONS_SRC);
  const routes = new Set<string>();

  for (const file of files) {
    const stripped = stripComments(readFileSync(file, "utf8"));

    collectDirectRoutes(stripped, routes);
    collectSharedHelperRoutes(stripped, file, routes);
  }

  return [...routes].sort();
}

function stationCallerFiles(dir: string): string[] {
  const entries = readdirSync(dir);

  return entries.flatMap((entry) => {
    const full = path.join(dir, entry);

    if (statSync(full).isDirectory()) {
      return isStationTransportDir(full) ? [] : stationCallerFiles(full);
    }

    return isNonTestTs(entry) ? [full] : [];
  });
}

function isStationTransportDir(fullPath: string): boolean {
  return fullPath === path.join(STATIONS_SRC, "transport");
}

function isNonTestTs(filename: string): boolean {
  return filename.endsWith(".ts") && !filename.endsWith(".test.ts");
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function collectDirectRoutes(source: string, routes: Set<string>): void {
  collectPlanCalls(source, routes);
  collectLiteralApiCalls(source, routes);
}

const PLAN_SUFFIX_ROUTES: ReadonlyArray<[string, string]> = [
  ["/markdown", "GET /api/plans/{id}/markdown"],
  ["/agent-edits", "POST /api/plans/{planId}/agent-edits"],
  ["/refine-settled", "POST /api/plans/{id}/refine-settled"],
  ["/author-waiting", "POST /api/plans/{id}/author-waiting"],
  ["/story", "POST /api/plans/{id}/story"],
];

function collectPlanCalls(source: string, routes: Set<string>): void {
  for (const match of source.matchAll(/requestPlan\(([^)]+)\)/g)) {
    routes.add(planRouteForArg(match[1]));
  }

  if (source.includes("/api/plans/${")) {
    routes.add("GET /api/plans/{planId}");
    routes.add("POST /api/plans/{planId}/agent-edits");
  }
}

function planRouteForArg(arg: string): string {
  const matched = PLAN_SUFFIX_ROUTES.find(([suffix]) => arg.includes(suffix));

  return matched ? matched[1] : "GET /api/plans/{planId}";
}

function collectLiteralApiCalls(source: string, routes: Set<string>): void {
  const patterns: Array<[RegExp, string]> = [
    [/\/api\/pack\/sync/, "POST /api/pack/sync"],
    [/\/api\/session-summary/, "POST /api/session-summary"],
    [/\/api\/context/, "POST /api/context"],
    [/\/api\/versions/, "GET /api/versions"],
    [/\/api\/utopia\/memory/, "POST /api/utopia/memory"],
    [/\/webhook\/ensure/, "POST /api/repos/{owner}/{repo}/webhook/ensure"],
    [
      /\/onboarding\/webhook/,
      "POST /api/repos/{owner}/{repo}/onboarding/webhook",
    ],
    [/\/utopia\/tracker/, "POST /api/repos/{owner}/{repo}/utopia/tracker"],
    [/\/utopia\/releases/, "POST /api/repos/{owner}/{repo}/utopia/releases"],
    [/\/utopia\/commits/, "POST /api/repos/{owner}/{repo}/utopia/commits"],
    [/\/utopia\/backfill/, "POST /api/repos/{owner}/{repo}/utopia/backfill"],
    [/\/ci-token/, "POST /api/repos/{owner}/{repo}/ci-token"],
    [/\/reconcile/, "POST /api/repos/{owner}/{repo}/reconcile"],
    [/\/pack\/check/, "POST /api/repos/{owner}/{repo}/pack/check"],
    [/(?<!\/api)\/pack\/sync/, "POST /api/repos/{owner}/{repo}/pack/sync"],
  ];

  for (const [pattern, route] of patterns) {
    if (pattern.test(source)) {
      routes.add(route);
    }
  }
}

function collectSharedHelperRoutes(
  source: string,
  filePath: string,
  routes: Set<string>,
): void {
  for (const [helperName, route] of Object.entries(SHARED_HELPER_ROUTES)) {
    if (new RegExp(`\\b${helperName}\\(`).test(source)) {
      routes.add(route);
    }
  }

  if (!importsStationProjectValue(source) || isIssuesFallbackFile(filePath)) {
    return;
  }

  collectStationPortRoutes(source, routes);
}

function collectStationPortRoutes(source: string, routes: Set<string>): void {
  for (const [member, route] of Object.entries(STATION_PROJECT_PORT_ROUTES)) {
    if (source.includes(`.${member}(`)) {
      routes.add(route);
    }
  }
}

function importsStationProjectValue(source: string): boolean {
  return /import\s*\{[^}]*\bcreateStationProject\b[^}]*\}\s*from\s*["']@re-cinq\/lore-shared/s.test(
    source,
  );
}

function isIssuesFallbackFile(filePath: string): boolean {
  return filePath.endsWith(path.join("planning", "file-issues", "issues.ts"));
}

function isMutationOutsideTokens(sql: string): boolean {
  return (
    /\b(INSERT|UPDATE|DELETE)\b/i.test(sql) &&
    !sql.includes("pipeline.api_tokens")
  );
}

function createLoreServer() {
  const pool = makePool();
  const sqlCalls: string[] = [];

  pool.query.mockImplementation((rawSql: string, params?: unknown[]) => {
    const sql = String(rawSql);

    sqlCalls.push(sql);

    return Promise.resolve({
      rows: queryRowsFor(sql, params),
    });
  });
  Object.assign(pool, {
    connect: async () => ({
      query: pool.query,
      release: () => undefined,
    }),
  });
  setPool(pool as never);

  const server = buildServer(() => pool as never);

  return {
    server,
    sqlCalls,
    call: (method: HttpMethod, url: string, token?: string, payload?: object) =>
      server.inject({
        method,
        url,
        payload,
        headers: token ? { authorization: `Bearer ${token}` } : undefined,
      }),
  };
}

const QUERY_HANDLERS: ReadonlyArray<{
  match: string;
  rows: (params: unknown[] | undefined) => unknown[];
}> = [
  {
    match: "FROM lore.repos",
    rows: () => [
      {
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
        settings: {},
        outcome_stats: null,
      },
    ],
  },
  {
    match: "FROM lore.plans",
    rows: (params) => [
      {
        id: String(params?.[0] ?? PLAN_ID),
        repo: "acme/app",
        title: "Plan",
        type: "feature",
        template_version: 1,
        status: "draft",
        approval: null,
        current_version: 1,
        created_by: "stations",
        created_at: new Date("2026-11-18T00:00:00Z"),
        updated_at: new Date("2026-11-18T00:00:00Z"),
      },
    ],
  },
  {
    match: "INSERT INTO pipeline.api_tokens",
    rows: () => [{ id: "tok-1", name: "ci:acme/app", scopes: ["write"] }],
  },
  {
    match: "INSERT INTO agent_memory.episodes",
    rows: () => [{ id: "ep-1" }],
  },
];

function queryRowsFor(sql: string, params: unknown[] | undefined): unknown[] {
  const matched = QUERY_HANDLERS.find((handler) => sql.includes(handler.match));

  return matched ? matched.rows(params) : [];
}
