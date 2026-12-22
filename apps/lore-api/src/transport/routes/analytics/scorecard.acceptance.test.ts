import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { metrics } from "@opentelemetry/api";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";
import { generateOpenApi } from "../../openapi/build-document.js";
import { routeList } from "../../route-list.js";

const ORIGINAL_ENV = { ...process.env };
const READ_SERVICE_TOKEN = "scorecard-read-service-token";
const WRITE_TOKEN = "scorecard-write-token";
const BEN_TOKEN = "scorecard-ben-token";
const NORA_TOKEN = "scorecard-nora-token";
const TOKEN_CREATED_AT = new Date("2023-11-14T22:00:00.000Z");
const WRITE_SQL_RE =
  /^\s*(insert|update|delete|create|alter|drop|truncate|merge)\b/i;

interface RecordedQuery {
  sql: string;
  params: unknown[] | undefined;
}

describe("PDLC Scorecard analytics route (T001)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    delete process.env.GITHUB_ORGS;
  });

  afterEach(() => {
    metrics.disable();
    process.env = { ...ORIGINAL_ENV };
    vi.clearAllMocks();
  });

  it.extend({
    spec: [
      "specs/pdlc-scorecard/spec.md#FR-019",
      "specs/pdlc-scorecard/spec.md#FR-012",
      "specs/pdlc-scorecard/spec.md#FR-007",
    ],
  })(
    "requires read scope, serves a 30-day response on GET /api/analytics/scorecard with an OpenAPI schema, and leaves GET /api/analytics unchanged",
    async () => {
      const issued: RecordedQuery[] = [];
      const server = buildServer(() => createScorecardPool(issued) as never);
      const anonymousReply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
      });
      const writeScopeReply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: bearer(WRITE_TOKEN),
      });
      const nullPoolReply = await buildServer(() => null).inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: AUTH,
      });

      expect({
        anonymousStatus: anonymousReply.statusCode,
        writeScopeStatus: writeScopeReply.statusCode,
        nullPoolStatus: nullPoolReply.statusCode,
        nullPoolBody: nullPoolReply.result,
      }).toEqual({
        anonymousStatus: 401,
        writeScopeStatus: 403,
        nullPoolStatus: 503,
        nullPoolBody: { error: "shared_token_use_unrecorded" },
      });

      issued.length = 0;
      const fixedNow = new Date("2023-11-15T00:00:00.000Z");

      vi.setSystemTime(fixedNow);
      const scorecardReply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: bearer(READ_SERVICE_TOKEN),
      });
      const scorecardQueries = dataQueriesOf(issued);
      const openapiCheck = scorecardOpenApiContract();

      expect({
        scorecardStatus: scorecardReply.statusCode,
        isObjectBody: isPlainObject(scorecardReply.result),
        hasThirtyDayWindow: hasThirtyDaySignal(
          scorecardReply.result,
          scorecardQueries,
          fixedNow.getTime(),
        ),
        openapiCheck,
      }).toEqual({
        scorecardStatus: 200,
        isObjectBody: true,
        hasThirtyDayWindow: true,
        openapiCheck: {
          hasOperation: true,
          tag: "Analytics",
          hasSchemaComponent: true,
        },
      });

      const analyticsReply = await server.inject({
        method: "GET",
        url: "/api/analytics",
        headers: bearer(READ_SERVICE_TOKEN),
      });

      expect({
        analyticsStatus: analyticsReply.statusCode,
        analyticsBody: analyticsReply.result,
      }).toEqual({
        analyticsStatus: 200,
        analyticsBody: {
          period: "month",
          usage: { llm_calls: 12, input_tokens: 900, output_tokens: 300 },
          tasks: { total: 10, succeeded: 7, failed: 2 },
          by_type: [{ task_type: "implementation", tasks: "6" }],
        },
      });
    },
  );

  it.extend({
    spec: [
      "specs/pdlc-scorecard/spec.md#FR-013",
      "specs/pdlc-scorecard/spec.md#FR-010",
    ],
  })(
    "scopes scorecard queries to the viewer's readable repositories via lowerRepos and excludes unreadable repositories from the response",
    async () => {
      const issued: RecordedQuery[] = [];
      const server = buildServer(() => createScorecardPool(issued) as never);

      const benReply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: bearer(BEN_TOKEN),
      });
      const benQueries = dataQueriesOf(issued);

      issued.length = 0;
      const noraReply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: bearer(NORA_TOKEN),
      });
      const noraQueries = dataQueriesOf(issued);

      expect({
        benStatus: benReply.statusCode,
        benRanQueries: benQueries.length > 0,
        benScopedToLowerAcme: benQueries.every((entry) =>
          hasRepoArrayParam(entry.params, ["acme/app"]),
        ),
        benLeaksSecretRepo: JSON.stringify(benReply.result).includes(
          "other/secret",
        ),
        noraStatus: noraReply.statusCode,
        noraScopedEmpty: noraQueries.every((entry) =>
          hasRepoArrayParam(entry.params, []),
        ),
        noraLeaksAnyRepo:
          JSON.stringify(noraReply.result).includes("acme/app") ||
          JSON.stringify(noraReply.result).includes("other/secret"),
      }).toEqual({
        benStatus: 200,
        benRanQueries: true,
        benScopedToLowerAcme: true,
        benLeaksSecretRepo: false,
        noraStatus: 200,
        noraScopedEmpty: true,
        noraLeaksAnyRepo: false,
      });
    },
  );

  it.extend({
    spec: [
      "specs/pdlc-scorecard/spec.md#FR-022",
      "specs/pdlc-scorecard/spec.md#FR-007",
    ],
  })(
    "performs only database reads and records no new metric series when serving GET /api/analytics/scorecard",
    async () => {
      const exporter = new InMemoryMetricExporter(
        AggregationTemporality.CUMULATIVE,
      );
      const reader = new PeriodicExportingMetricReader({
        exporter,
        exportIntervalMillis: 60_000,
      });
      const provider = new MeterProvider({ readers: [reader] });

      metrics.setGlobalMeterProvider(provider);

      const issued: RecordedQuery[] = [];
      const server = buildServer(() => createScorecardPool(issued) as never);
      const reply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: bearer(READ_SERVICE_TOKEN),
      });
      const scorecardQueries = dataQueriesOf(issued);
      const collected = await reader.collect();
      const recordedMetricNames = collected.resourceMetrics.scopeMetrics
        .flatMap((scopeMetric) => scopeMetric.metrics)
        .map((metric) => metric.descriptor.name);

      await provider.shutdown();

      expect({
        status: reply.statusCode,
        hasWriteSql: scorecardQueries.some((entry) =>
          WRITE_SQL_RE.test(entry.sql),
        ),
        hasScorecardMetric: recordedMetricNames.some((name) =>
          name.includes("scorecard"),
        ),
      }).toEqual({
        status: 200,
        hasWriteSql: false,
        hasScorecardMetric: false,
      });
    },
  );
});

describe("PDLC Scorecard refusals (T001 test review)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    delete process.env.GITHUB_ORGS;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.clearAllMocks();
  });

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-019" })(
    "refuses a made-up bearer token with 401 and runs no scorecard query",
    async () => {
      const issued: RecordedQuery[] = [];
      const server = buildServer(() => createScorecardPool(issued) as never);
      const reply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: bearer("scorecard-made-up-token"),
      });

      expect({
        status: reply.statusCode,
        scorecardQueries: issued.filter((q) => q.sql.includes("pipeline.tasks"))
          .length,
        leaksItems: JSON.stringify(reply.result).includes("items"),
      }).toEqual({ status: 401, scorecardQueries: 0, leaksItems: false });
    },
  );

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-007" })(
    "answers a server error, never a zeroed scorecard, when the scorecard query fails",
    async () => {
      const issued: RecordedQuery[] = [];
      const pool = createScorecardPool(issued);
      const inner = pool.query.getMockImplementation();

      pool.query.mockImplementation(
        async (sql: string, params?: unknown[] | undefined) => {
          if (sql.includes("FROM pipeline.tasks")) {
            issued.push({ sql, params });
            throw new Error("connection terminated unexpectedly");
          }

          return inner?.(sql, params);
        },
      );
      const server = buildServer(() => pool as never);
      const reply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: bearer(BEN_TOKEN),
      });

      expect({
        isServerError: reply.statusCode >= 500,
        leaksItems: JSON.stringify(reply.result).includes("items"),
      }).toEqual({ isServerError: true, leaksItems: false });
    },
  );
});

function bearer(token: string) {
  return { authorization: `Bearer ${token}` };
}

function isPlainObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function dataQueriesOf(issued: RecordedQuery[]): RecordedQuery[] {
  return issued.filter(
    (entry) =>
      !entry.sql.includes("pipeline.api_tokens") &&
      !entry.sql.includes("pipeline.user_session_tokens") &&
      !entry.sql.includes("shared_token_uses"),
  );
}

function hasRepoArrayParam(
  params: unknown[] | undefined,
  expected: string[],
): boolean {
  return Boolean(
    params?.some(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === expected.length &&
        entry.every((repoName, idx) => repoName === expected[idx]),
    ),
  );
}

function hasThirtyDaySignal(
  payload: unknown,
  queries: RecordedQuery[],
  nowMs: number,
): boolean {
  const serialized = JSON.stringify(payload) ?? "";

  if (/\b30\b|"30d"/.test(serialized)) {
    return true;
  }

  return queries.some((entry) => queryCoversThirtyDays(entry, nowMs));
}

function queryCoversThirtyDays(entry: RecordedQuery, nowMs: number): boolean {
  if (/30\s*days?/i.test(entry.sql)) {
    return true;
  }

  return Boolean(
    entry.params?.some((param) => isAboutThirtyDaysAgo(param, nowMs)),
  );
}

function isAboutThirtyDaysAgo(param: unknown, nowMs: number): boolean {
  const ms = parseTimestampMs(param);

  if (Number.isNaN(ms)) {
    return false;
  }
  const daysAgo = (nowMs - ms) / 86_400_000;

  return daysAgo >= 29 && daysAgo <= 31;
}

function parseTimestampMs(param: unknown): number {
  if (param instanceof Date) {
    return param.getTime();
  }

  return typeof param === "string" ? Date.parse(param) : Number.NaN;
}

type OpenApiGetOperation = {
  tags?: string[];
  responses?: Record<
    string,
    { content?: Record<string, { schema?: { $ref?: string } }> }
  >;
};

function scorecardOpenApiContract() {
  const { document } = generateOpenApi(routeList(() => null));
  const pathItem = document.paths["/api/analytics/scorecard"] as
    { get?: OpenApiGetOperation } | undefined;
  const op = pathItem?.get;
  const componentName = responseSchemaRefName(op?.responses?.["200"]);

  return {
    hasOperation: Boolean(op),
    tag: firstTagOf(op),
    hasSchemaComponent: hasNamedComponent(
      document.components.schemas,
      componentName,
    ),
  };
}

function firstTagOf(op: OpenApiGetOperation | undefined): string | null {
  const tags = op?.tags;

  return tags?.[0] ?? null;
}

function responseSchemaRefName(
  response:
    { content?: Record<string, { schema?: { $ref?: string } }> } | undefined,
): string | undefined {
  const media = response?.content?.["application/json"];

  return schemaRefName(media?.schema);
}

function schemaRefName(
  schema: { $ref?: string } | undefined,
): string | undefined {
  return schema?.$ref?.split("/").pop();
}

function hasNamedComponent(
  schemas: Record<string, unknown>,
  componentName: string | undefined,
): boolean {
  return componentName !== undefined && Boolean(schemas[componentName]);
}

function createScorecardPool(issued: RecordedQuery[]) {
  const pool = makePool();

  pool.query.mockImplementation(
    async (sql: string, params?: unknown[] | undefined) => {
      issued.push({ sql, params });

      return { rows: queryRowsFor(sql, params) };
    },
  );

  return pool;
}

function queryRowsFor(sql: string, params: unknown[] | undefined): unknown[] {
  if (sql.includes("UPDATE pipeline.api_tokens")) {
    return tokenRows(params);
  }

  if (sql.includes("FROM pipeline.llm_calls")) {
    return [{ calls: "12", input_tokens: "900", output_tokens: "300" }];
  }

  if (sql.includes("FROM pipeline.tasks")) {
    return taskAnalyticsRows(sql, params);
  }

  return genericScorecardRows(sql, params);
}

function taskAnalyticsRows(
  sql: string,
  params: unknown[] | undefined,
): unknown[] {
  if (sql.includes("GROUP BY t.task_type")) {
    return [{ task_type: "implementation", tasks: "6" }];
  }

  if (sql.toLowerCase().includes("count(")) {
    return [{ total: "10", succeeded: "7", failed: "2" }];
  }

  return filteredRepoRows(params, (repo) => ({
    id: `task-${repo}`,
    target_repo: repo,
    repo,
    status: "merged",
    created_at: new Date("2023-11-10T12:00:00.000Z"),
  }));
}

function genericScorecardRows(
  sql: string,
  params: unknown[] | undefined,
): unknown[] {
  const lowerSql = sql.toLowerCase();

  if (lowerSql.includes("count(") && !lowerSql.includes("group by")) {
    const matched = matchedRepos(params);

    return [
      {
        count: String(matched.length),
        total: String(matched.length),
        passed: String(matched.length),
        calls: String(matched.length),
      },
    ];
  }

  return filteredRepoRows(params, (repo) => ({
    id: `row-${repo}`,
    repo,
    target_repo: repo,
    full_name: repo,
    status: "merged",
    created_at: new Date("2023-11-10T12:00:00.000Z"),
    merged_at: new Date("2023-11-11T12:00:00.000Z"),
  }));
}

function filteredRepoRows<T>(
  params: unknown[] | undefined,
  build: (repo: string) => T,
): T[] {
  return matchedRepos(params).map(build);
}

function matchedRepos(params: unknown[] | undefined): string[] {
  const allowed = repoFilterOf(params);
  const all = ["acme/app", "other/secret"];

  return allowed ? all.filter((repo) => allowed.has(repo)) : all;
}

function repoFilterOf(params: unknown[] | undefined): Set<string> | null {
  if (params?.some((entry) => Array.isArray(entry) && entry.length === 0)) {
    return new Set();
  }

  const list = params?.find(
    (entry): entry is string[] =>
      Array.isArray(entry) &&
      entry.length > 0 &&
      entry.every(
        (repoName) => typeof repoName === "string" && repoName.includes("/"),
      ),
  );

  return list ? new Set(list.map((name) => name.toLowerCase())) : null;
}

function tokenRows(params: unknown[] | undefined): unknown[] {
  const tokensByHash: Record<string, unknown> = {
    [sha256(READ_SERVICE_TOKEN)]: serviceToken(["read"]),
    [sha256(WRITE_TOKEN)]: serviceToken(["write"]),
    [sha256(BEN_TOKEN)]: personToken("Ben", ["Acme/App"], "ben"),
    [sha256(NORA_TOKEN)]: personToken("Nora", [], "nora"),
  };
  const row = tokensByHash[String(params?.[0])];

  return row ? [row] : [];
}

function sha256(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function personToken(
  displayName: string,
  repos: string[],
  login = displayName,
) {
  return {
    scopes: ["read"],
    kind: "user",
    github_id: "4242",
    login,
    displayName,
    avatarUrl: null,
    repos,
    startedAt: TOKEN_CREATED_AT,
    expiresAt: null,
  };
}

function serviceToken(scopes: string[]) {
  return {
    scopes,
    kind: "service",
    login: null,
    displayName: null,
    avatarUrl: null,
    repos: [],
    startedAt: null,
    expiresAt: null,
  };
}
