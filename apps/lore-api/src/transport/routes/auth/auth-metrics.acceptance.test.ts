import { createHash, createHmac, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { metrics } from "@opentelemetry/api";
import type { Pool } from "pg";
import { startPrometheusMetrics } from "@re-cinq/lore-shared/otel/prometheus-metrics.js";
import {
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";
import { encryptTokenPair } from "../../../work/auth/token-cipher.js";
import { freshAccessToken } from "../../../work/auth/user-token-refresh.js";
import { GITHUB_APP_WEBHOOK_PATH } from "../webhooks/webhook-github-app.js";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const BEN_TOKEN = "ben-metrics-session";
const READ_SERVICE_TOKEN = "read-metrics-service";
const APP_WEBHOOK_SECRET = "app-metrics-webhook-secret";
const FIXED_NOW_MS = new Date("2026-11-23T12:00:00.000Z").getTime();

interface CounterSample {
  labels: Record<string, string>;
  value: number;
}

interface CounterFamily {
  name: string;
  samples: CounterSample[];
}

interface StoredTokenRow {
  encryptedTokens: string;
  accessTokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
  refreshingUntil: Date | null;
  revoked: boolean;
}

describe("Operator metrics for auth refusals, refresh failures, and revocation failures (FR-130, FR-131, FR-133)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
    process.env.GITHUB_APP_CLIENT_ID = "Iv1.metrics";
    process.env.GITHUB_APP_CLIENT_SECRET = "metrics-client-secret";
    process.env.GITHUB_APP_WEBHOOK_SECRET = APP_WEBHOOK_SECRET;
    process.env.GITHUB_TOKEN = "ghs_metrics_installation";
    delete process.env.GITHUB_APP_ID;
  });

  afterEach(() => {
    metrics.disable();
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
  });

  it("exports a Prometheus counter of refused auth and repo-guard requests labeled by refusal reason", async () => {
    const started = startPrometheusMetrics({
      serviceName: "lore-api",
      port: 19471,
    });

    try {
      const server = buildServer(() => createGuardPool());
      const statuses = await sendGuardRequests(server);
      const counters = await scrapeCounters(19471);
      const refusalCounter = findRefusalCounter(counters);

      expect({
        statuses,
        hasRefusalCounter: Boolean(refusalCounter),
        reasons: refusalCounter ? refusalReasonsOf(refusalCounter) : [],
        values: refusalCounter ? sampleValuesOf(refusalCounter) : [],
      }).toEqual({
        statuses: [200, 401, 401, 403, 403],
        hasRefusalCounter: true,
        reasons: [
          expect.any(String),
          expect.any(String),
          expect.any(String),
          expect.any(String),
        ],
        values: [1, 1, 1, 1],
      });
    } finally {
      await started.stop();
    }
  });

  it("exports a Prometheus counter of failed user-token refresh attempts", async () => {
    vi.setSystemTime(FIXED_NOW_MS);
    const started = startPrometheusMetrics({
      serviceName: "lore-api",
      port: 19472,
    });

    try {
      const pool = createRefreshPool(["s-ok", "s-refused", "s-offline"]);
      const outcomes = await runRefreshAttempts(pool);

      expect(outcomes).toEqual({
        statuses: ["ok", 401, 503],
        baselineCount: 0,
        failureCounterDeltas: [2],
      });
    } finally {
      await started.stop();
    }
  });

  it("exports a Prometheus counter of failed revocation events", async () => {
    const started = startPrometheusMetrics({
      serviceName: "lore-api",
      port: 19473,
    });

    try {
      const outcomes = await runRevocationDeliveries();

      expect(outcomes).toEqual({
        statuses: [202, 202, 500, 503],
        baselineCount: 0,
        failureCounterDeltas: [2],
      });
    } finally {
      await started.stop();
    }
  });
});

async function sendGuardRequests(
  server: ReturnType<typeof buildServer>,
): Promise<number[]> {
  const allowed = await server.inject({
    method: "GET",
    url: "/api/repos",
    headers: { authorization: `Bearer ${BEN_TOKEN}` },
  });
  const missingToken = await server.inject({
    method: "GET",
    url: "/api/repos",
  });
  const invalidToken = await server.inject({
    method: "GET",
    url: "/api/repos",
    headers: { authorization: "Bearer unknown-metrics-token" },
  });
  const insufficientScope = await server.inject({
    method: "POST",
    url: "/api/onboard",
    headers: { authorization: `Bearer ${READ_SERVICE_TOKEN}` },
    payload: { repo: "acme/app" },
  });
  const repoDenied = await server.inject({
    method: "GET",
    url: "/api/repos/other/secret/chunk-summary",
    headers: { authorization: `Bearer ${BEN_TOKEN}` },
  });

  return [
    allowed.statusCode,
    missingToken.statusCode,
    invalidToken.statusCode,
    insufficientScope.statusCode,
    repoDenied.statusCode,
  ];
}

async function runRefreshAttempts(pool: Pool) {
  const statuses: Array<string | number> = [];

  installOAuthRefreshStub(() => rotatedPairResponse());
  statuses.push(await refreshOutcome(pool, "s-ok"));
  const baseline = await scrapeCounters(19472);

  installOAuthRefreshStub(() =>
    jsonResponse({ error: "bad_refresh_token" }, 200),
  );
  statuses.push(await refreshOutcome(pool, "s-refused"));
  installOAuthRefreshStub(() => {
    throw connectionRefusedError();
  });
  statuses.push(await refreshOutcome(pool, "s-offline"));
  const after = await scrapeCounters(19472);

  return {
    statuses,
    baselineCount: customCounterSum(baseline, ["lore_http_requests_total"]),
    failureCounterDeltas: positiveDeltas(baseline, after, [
      "lore_http_requests_total",
    ]),
  };
}

async function runRevocationDeliveries() {
  let activePool: Pool | null = createRevocationPool("ok");
  const server = buildServer(() => activePool);
  const statuses: number[] = [];

  statuses.push(
    (await postRevocation(server, "d-revoked-ok", "revoked")).statusCode,
  );
  statuses.push(
    (await postRevocation(server, "d-other-ok", "created")).statusCode,
  );
  const baseline = await scrapeCounters(19473);

  activePool = createRevocationPool("fail");
  statuses.push(
    (await postRevocation(server, "d-db-fail", "revoked")).statusCode,
  );
  activePool = null;
  statuses.push(
    (await postRevocation(server, "d-no-pool", "revoked")).statusCode,
  );
  const after = await scrapeCounters(19473);

  return {
    statuses,
    baselineCount: customCounterSum(baseline, [
      "lore_http_requests_total",
      "lore_webhook_events_total",
    ]),
    failureCounterDeltas: positiveDeltas(baseline, after, [
      "lore_http_requests_total",
      "lore_webhook_events_total",
    ]),
  };
}

function postRevocation(
  server: ReturnType<typeof buildServer>,
  deliveryId: string,
  action: string,
) {
  const body = JSON.stringify({
    action,
    sender: { id: 4242, login: "ada" },
  });
  const signature =
    "sha256=" +
    createHmac("sha256", APP_WEBHOOK_SECRET).update(body).digest("hex");

  return server.inject({
    method: "POST",
    url: GITHUB_APP_WEBHOOK_PATH,
    headers: {
      "content-type": "application/json",
      "x-github-event": "github_app_authorization",
      "x-github-delivery": deliveryId,
      "x-hub-signature-256": signature,
    },
    payload: body,
  });
}

function createGuardPool(): Pool {
  const pool = makePool();
  const tokens = buildGuardTokens();

  pool.query.mockImplementation((rawSql: unknown, params: unknown[] = []) => {
    const sql = String(rawSql);

    if (sql.includes("UPDATE pipeline.api_tokens")) {
      const found = tokens[String(params[0])];

      return Promise.resolve({ rows: found ? [found] : [] });
    }

    if (sql.includes("count(*)::int as total FROM lore.repos")) {
      return Promise.resolve({ rows: [{ total: 1 }] });
    }

    if (sql.includes("FROM lore.repos")) {
      return Promise.resolve({ rows: [acmeRepoRow()] });
    }

    return Promise.resolve({ rows: [] });
  });

  return pool as unknown as Pool;
}

function buildGuardTokens(): Record<string, Record<string, unknown>> {
  const now = new Date(Date.now());

  return {
    [sha256Hex(BEN_TOKEN)]: {
      scopes: ["admin"],
      kind: "user",
      github_id: "4242",
      login: "ben",
      displayName: "Ben",
      avatarUrl: null,
      repos: ["acme/app"],
      startedAt: now,
      reposRefreshedAt: now,
      expiresAt: null,
    },
    [sha256Hex(READ_SERVICE_TOKEN)]: {
      scopes: ["read"],
      kind: "service",
      login: null,
      displayName: null,
      avatarUrl: null,
      repos: [],
      startedAt: null,
      expiresAt: null,
    },
  };
}

function acmeRepoRow() {
  return {
    id: "r-acme",
    owner: "acme",
    name: "app",
    full_name: "acme/app",
    team: "platform",
    onboarded_at: new Date("2026-11-18T00:00:00Z"),
    last_ingested_at: null,
    onboarding_pr_url: "https://github.com/acme/app/pull/1",
    onboarding_pr_merged: false,
    settings: {},
    outcome_stats: null,
    task_count: 0,
    active_agents: 0,
  };
}

function createRefreshPool(sessionIds: string[]): Pool {
  const rows = new Map<string, StoredTokenRow>();

  for (const sessionId of sessionIds) {
    rows.set(sessionId, {
      encryptedTokens: encryptTokenPair(
        { accessToken: "ghu_due", refreshToken: "ghr_due" },
        ENCRYPTION_KEY,
      ),
      accessTokenExpiresAt: new Date(FIXED_NOW_MS + 60_000),
      refreshTokenExpiresAt: new Date(FIXED_NOW_MS + 86_400_000),
      refreshingUntil: null,
      revoked: false,
    });
  }
  const pool = makePool();
  const runQuery = (rawSql: unknown, params: unknown[] = []) =>
    Promise.resolve(executeRefreshSql(rows, String(rawSql), params));

  pool.query.mockImplementation(runQuery);
  pool.connect.mockImplementation(async () => ({
    query: runQuery,
    release: vi.fn(),
  }));

  return pool as unknown as Pool;
}

function executeRefreshSql(
  rows: Map<string, StoredTokenRow>,
  sql: string,
  params: unknown[],
) {
  if (
    sql.startsWith("SELECT") &&
    sql.includes("pipeline.user_session_tokens")
  ) {
    return { rows: liveSessionRows(rows.get(String(params[0] ?? ""))) };
  }
  applyRefreshMutation(rows, sql, params);

  return { rows: [] };
}

function liveSessionRows(entry: StoredTokenRow | undefined): StoredTokenRow[] {
  return entry && !entry.revoked ? [entry] : [];
}

function applyRefreshMutation(
  rows: Map<string, StoredTokenRow>,
  sql: string,
  params: unknown[],
): void {
  const sessionId = String(params[0] ?? "");
  const entry = rows.get(sessionId);

  if (sql.includes("DELETE FROM pipeline.user_session_tokens")) {
    rows.delete(sessionId);

    return;
  }

  if (!entry) {
    return;
  }

  if (sql.includes("UPDATE pipeline.user_session_tokens")) {
    applySessionTokenUpdate(entry, params);
  }
  revokeRefreshEntry(entry, sql);
}

function revokeRefreshEntry(entry: StoredTokenRow, sql: string): void {
  if (sql.includes("UPDATE pipeline.api_tokens")) {
    entry.revoked = true;
  }
}

function applySessionTokenUpdate(
  entry: StoredTokenRow,
  params: unknown[],
): void {
  entry.encryptedTokens = String(params[1]);
  entry.accessTokenExpiresAt = (params[2] as Date | null) ?? null;
  entry.refreshTokenExpiresAt = (params[3] as Date | null) ?? null;
  entry.refreshingUntil =
    params.length === 5 ? ((params[4] as Date | null) ?? null) : null;
}

function createRevocationPool(mode: "ok" | "fail"): Pool {
  const pool = makePool();
  const runQuery = (rawSql: unknown) => {
    const sql = String(rawSql);

    if (mode === "fail" && isRevocationWrite(sql)) {
      return Promise.reject(new Error("connection terminated"));
    }

    return Promise.resolve({ rows: [] });
  };

  pool.query.mockImplementation(runQuery);
  pool.connect.mockImplementation(async () => ({
    query: runQuery,
    release: vi.fn(),
  }));

  return pool as unknown as Pool;
}

function isRevocationWrite(sql: string): boolean {
  return (
    sql.includes("pg_advisory_xact_lock") ||
    sql.includes("pipeline.person_generations")
  );
}

function installOAuthRefreshStub(onRefresh: () => Response): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();

    if (url.startsWith("http://127.0.0.1:")) {
      return ORIGINAL_FETCH(input);
    }

    if (url === "https://github.com/login/oauth/access_token") {
      return onRefresh();
    }

    return jsonResponse({ message: `unexpected ${url}` }, 404);
  }) as typeof fetch;
}

async function refreshOutcome(
  pool: Pool,
  sessionId: string,
): Promise<string | number> {
  return freshAccessToken(pool, sessionId).then(
    () => "ok",
    (err: { output?: { statusCode?: number }; message?: string }) =>
      err.output?.statusCode ?? err.message ?? "error",
  );
}

async function scrapeCounters(port: number): Promise<CounterFamily[]> {
  const response = await ORIGINAL_FETCH(`http://127.0.0.1:${port}/metrics`, {
    signal: AbortSignal.timeout(5_000),
  });
  const body = await response.text();

  return parsePrometheusCounters(body);
}

function parsePrometheusCounters(text: string): CounterFamily[] {
  const families = new Map<string, CounterSample[]>();
  const counterNames = new Set<string>();

  for (const line of text.split(/\r?\n/)) {
    recordPrometheusLine(line.trim(), counterNames, families);
  }

  return [...counterNames].map((name) => ({
    name,
    samples: families.get(name) ?? [],
  }));
}

function recordPrometheusLine(
  line: string,
  counterNames: Set<string>,
  families: Map<string, CounterSample[]>,
): void {
  if (!line) {
    return;
  }
  const counterName = counterNameOfTypeHeader(line);

  if (counterName) {
    counterNames.add(counterName);

    return;
  }

  if (!line.startsWith("#")) {
    parseSampleLine(line, families);
  }
}

function counterNameOfTypeHeader(line: string): string | null {
  if (!line.startsWith("# TYPE ")) {
    return null;
  }
  const [, , name, kind] = line.split(/\s+/);

  return name && kind === "counter" ? name : null;
}

function parseSampleLine(
  line: string,
  families: Map<string, CounterSample[]>,
): void {
  const match =
    /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+([0-9.eE+-]+)/.exec(line);

  if (!match) {
    return;
  }
  const name = match[1];
  const rawLabels = match[2] ?? "";
  const value = Number(match[3]);
  const list = families.get(name) ?? [];

  list.push({ labels: parseLabels(rawLabels), value });
  families.set(name, list);
}

function parseLabels(rawLabels: string): Record<string, string> {
  const labels: Record<string, string> = {};

  for (const match of rawLabels.matchAll(
    /([a-zA-Z_][a-zA-Z0-9_]*)="([^"]*)"/g,
  )) {
    labels[match[1]] = match[2];
  }

  return labels;
}

function findRefusalCounter(
  counters: CounterFamily[],
): CounterFamily | undefined {
  return counters.find(
    (family) =>
      family.name !== "lore_http_requests_total" &&
      family.samples.length > 0 &&
      family.samples.every((sample) => Boolean(sample.labels.reason)),
  );
}

function refusalReasonsOf(family: CounterFamily): string[] {
  return [...new Set(family.samples.map((sample) => sample.labels.reason))];
}

function sampleValuesOf(family: CounterFamily): number[] {
  return family.samples.map((sample) => sample.value);
}

function customCounterSum(
  counters: CounterFamily[],
  ignoredNames: string[],
): number {
  const ignored = new Set(ignoredNames);

  return counters
    .filter((family) => !ignored.has(family.name))
    .reduce((sum, family) => sum + familyTotal(family), 0);
}

function positiveDeltas(
  baseline: CounterFamily[],
  after: CounterFamily[],
  ignoredNames: string[],
): number[] {
  const ignored = new Set(ignoredNames);
  const beforeByName = new Map(
    baseline.map((family) => [family.name, familyTotal(family)]),
  );

  return after
    .filter((family) => !ignored.has(family.name))
    .map((family) => familyTotal(family) - (beforeByName.get(family.name) ?? 0))
    .filter((delta) => delta > 0);
}

function familyTotal(family: CounterFamily): number {
  return family.samples.reduce((sum, sample) => sum + sample.value, 0);
}

function rotatedPairResponse(): Response {
  return jsonResponse({
    access_token: "ghu_rotated_metrics",
    token_type: "bearer",
    expires_in: 28800,
    refresh_token: "ghr_rotated_metrics",
    refresh_token_expires_in: 15897600,
  });
}

function connectionRefusedError(): TypeError {
  const cause = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), {
    code: "ECONNREFUSED",
  });

  return Object.assign(new TypeError("fetch failed"), { cause });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}
