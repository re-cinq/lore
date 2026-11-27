import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { metrics } from "@opentelemetry/api";
import type { Pool } from "pg";
import { startPrometheusMetrics } from "@re-cinq/lore-shared/otel/prometheus-metrics.js";
import {
  LEGACY_TOKEN,
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

const FIXED_NOW_SEC = 1_699_999_000;
const ISSUER = "https://token.actions.githubusercontent.com";
const API_URL = "https://lore-api.example";
const DB_ADMIN_TOKEN = "db-admin-metrics-token";
const TRUSTED_KEYS = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ROGUE_KEYS = generateKeyPairSync("rsa", { modulusLength: 2048 });
const TRUSTED_JWK = {
  ...TRUSTED_KEYS.publicKey.export({ format: "jwk" }),
  kid: "k1",
  alg: "RS256",
  use: "sig",
};

interface MetricSample {
  labels: Record<string, string>;
  value: number;
}

interface MetricFamily {
  name: string;
  kind: "counter" | "gauge";
  samples: MetricSample[];
}

interface RepoMoveFixture {
  full_name: string;
  webhook_moved: boolean;
  workflow_moved: boolean;
}

describe("Operator metrics for identity refusals, shared token callers, and repository move counts (FR-132, FR-134, FR-135, FR-256)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_API_URL = API_URL;
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    delete process.env.GITHUB_HOST;
    installOidcFetch();
  });

  afterEach(() => {
    metrics.disable();
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
  });

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-132",
  })(
    "exports a Prometheus counter of refused identity tokens distinct from valid identity tokens and non-JWT bearer refusals",
    async () => {
      const started = startPrometheusMetrics({
        serviceName: "lore-api",
        port: 19474,
      });

      try {
        vi.setSystemTime(FIXED_NOW_SEC * 1000);
        const server = buildServer(() => createIdentityPool());
        const validStatus = await postIngestStatus(
          server,
          signJwt(baseClaims(FIXED_NOW_SEC)),
        );
        const nonJwtStatus = await postIngestStatus(server, "not-a-jwt-token");
        const baseline = await scrapeMetrics(19474);
        const expiredStatus = await postIngestStatus(
          server,
          signJwt({ ...baseClaims(FIXED_NOW_SEC), exp: FIXED_NOW_SEC - 60 }),
        );
        const rogueStatus = await postIngestStatus(
          server,
          signJwt(baseClaims(FIXED_NOW_SEC), ROGUE_KEYS.privateKey),
        );
        const after = await scrapeMetrics(19474);

        expect({
          statuses: [validStatus, nonJwtStatus, expiredStatus, rogueStatus],
          identityRefusalDeltas: identityRefusalDeltas(baseline, after),
        }).toEqual({
          statuses: [200, 401, 401, 401],
          identityRefusalDeltas: [2],
        });
      } finally {
        await started.stop();
      }
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-134",
  })(
    "exports a Prometheus counter of shared admin token uses by caller and excludes non-shared bearer tokens",
    async () => {
      const started = startPrometheusMetrics({
        serviceName: "lore-api",
        port: 19475,
      });

      try {
        const server = buildServer(() => createSharedTokenPool());
        const statuses = [
          await getReposStatus(server, DB_ADMIN_TOKEN, "ci-runner/1.0"),
          await getReposStatus(server, LEGACY_TOKEN, "lore-cli/1.0"),
          await getReposStatus(server, LEGACY_TOKEN, "lore-cli/1.0"),
          await getReposStatus(server, LEGACY_TOKEN, "legacy-workflow/2.0"),
        ];
        const families = await scrapeMetrics(19475);
        const callerCounter = findCallerCounter(families);

        expect({
          statuses,
          hasCallerCounter: Boolean(callerCounter),
          cliCount: callerCounter
            ? sampleValueForLabel(callerCounter, "lore-cli/1.0")
            : null,
          workflowCount: callerCounter
            ? sampleValueForLabel(callerCounter, "legacy-workflow/2.0")
            : null,
          dbCallerPresent: callerCounter
            ? sampleValueForLabel(callerCounter, "ci-runner/1.0") !== null
            : false,
        }).toEqual({
          statuses: [200, 200, 200, 200],
          hasCallerCounter: true,
          cliCount: 2,
          workflowCount: 1,
          dbCallerPresent: false,
        });
      } finally {
        await started.stop();
      }
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-135",
  })(
    "exports a Prometheus gauge of the number of repositories still on the shared webhook secret",
    async () => {
      const started = startPrometheusMetrics({
        serviceName: "lore-api",
        port: 19476,
      });
      const server = buildServer(() =>
        createRepoMovePool([
          { full_name: "acme/one", webhook_moved: false, workflow_moved: true },
          { full_name: "acme/two", webhook_moved: false, workflow_moved: true },
          {
            full_name: "acme/three",
            webhook_moved: false,
            workflow_moved: true,
          },
          { full_name: "acme/four", webhook_moved: true, workflow_moved: true },
        ]),
      );

      try {
        await server.start();
        const families = await scrapeMetrics(19476);

        expect(positiveGaugeValues(families)).toEqual([3]);
      } finally {
        await server.stop();
        await started.stop();
      }
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-256",
  })(
    "exports a Prometheus gauge of the number of repositories whose workflow is not yet moved",
    async () => {
      const started = startPrometheusMetrics({
        serviceName: "lore-api",
        port: 19477,
      });
      const server = buildServer(() =>
        createRepoMovePool([
          { full_name: "acme/one", webhook_moved: true, workflow_moved: false },
          { full_name: "acme/two", webhook_moved: true, workflow_moved: false },
          {
            full_name: "acme/three",
            webhook_moved: true,
            workflow_moved: true,
          },
          { full_name: "acme/four", webhook_moved: true, workflow_moved: true },
          { full_name: "acme/five", webhook_moved: true, workflow_moved: true },
        ]),
      );

      try {
        await server.start();
        const families = await scrapeMetrics(19477);

        expect(positiveGaugeValues(families)).toEqual([2]);
      } finally {
        await server.stop();
        await started.stop();
      }
    },
  );
});

describe("Repository move gauges when lore.repos cannot be read (FR-135, FR-256)", () => {
  afterEach(() => {
    metrics.disable();
  });

  it.extend({
    spec: [
      "specs/machine-callers-own-credentials/spec.md#FR-135",
      "specs/machine-callers-own-credentials/spec.md#FR-256",
    ],
  })(
    "reports no repository move count, rather than a zero, when the count query fails",
    async () => {
      const started = startPrometheusMetrics({
        serviceName: "lore-api",
        port: 19478,
      });
      const server = buildServer(() => createFailingRepoMovePool());

      try {
        await server.start();
        const families = await scrapeMetrics(19478);
        const moveSamples = families
          .filter(
            (family) =>
              family.name.includes("on_shared_webhook_secret") ||
              family.name.includes("workflow_not_moved"),
          )
          .flatMap((family) => family.samples);

        expect(moveSamples).toEqual([]);
      } finally {
        await server.stop();
        await started.stop();
      }
    },
  );
});

function createFailingRepoMovePool(): Pool {
  const pool = makePool();

  pool.query.mockImplementation((rawSql: unknown) => {
    const sql = String(rawSql);

    if (sql.includes("lore.repos") && /^\s*SELECT\b/i.test(sql)) {
      return Promise.reject(new Error("connection terminated"));
    }

    return Promise.resolve({ rows: [] });
  });

  return pool as unknown as Pool;
}

async function postIngestStatus(
  server: ReturnType<typeof buildServer>,
  token: string,
): Promise<number> {
  const response = await server.inject({
    method: "POST",
    url: "/api/ingest",
    headers: { authorization: `Bearer ${token}` },
    payload: { files: [], repo: "acme/app" },
  });

  return response.statusCode;
}

async function getReposStatus(
  server: ReturnType<typeof buildServer>,
  token: string,
  userAgent: string,
): Promise<number> {
  const response = await server.inject({
    method: "GET",
    url: "/api/repos",
    headers: {
      authorization: `Bearer ${token}`,
      "user-agent": userAgent,
    },
  });

  return response.statusCode;
}

function createIdentityPool(): Pool {
  const pool = makePool();

  pool.query.mockImplementation((rawSql: unknown) => {
    const sql = String(rawSql);

    if (sql.includes("SELECT team FROM lore.repos")) {
      return Promise.resolve({ rows: [{ team: null }] });
    }

    if (sql.includes("lore.repos") && /^\s*SELECT\b/i.test(sql)) {
      return Promise.resolve({
        rows: [
          {
            id: "r-acme",
            owner: "acme",
            name: "app",
            full_name: "acme/app",
            github_id: "1001",
            owner_id: "2001",
            default_branch: "main",
          },
        ],
      });
    }

    return Promise.resolve({ rows: [] });
  });

  return pool as unknown as Pool;
}

function createSharedTokenPool(): Pool {
  const pool = makePool();
  const dbTokenHash = createHash("sha256").update(DB_ADMIN_TOKEN).digest("hex");

  pool.query.mockImplementation((rawSql: unknown, params: unknown[] = []) => {
    const sql = String(rawSql);

    if (sql.includes("UPDATE pipeline.api_tokens")) {
      return Promise.resolve({
        rows:
          params[0] === dbTokenHash
            ? [
                {
                  id: "tok-db-1",
                  scopes: ["admin"],
                  kind: "service",
                  login: null,
                  displayName: null,
                  avatarUrl: null,
                  repos: [],
                  startedAt: new Date("2026-11-27T09:00:00.000Z"),
                  expiresAt: null,
                },
              ]
            : [],
      });
    }

    if (/insert\s+into\s+lore\.shared_token_uses/i.test(sql)) {
      return Promise.resolve({ rows: [{ id: 1 }] });
    }

    if (sql.includes("count(*)::int as total FROM lore.repos")) {
      return Promise.resolve({ rows: [{ total: 0 }] });
    }

    return Promise.resolve({ rows: [] });
  });

  return pool as unknown as Pool;
}

function createRepoMovePool(repos: RepoMoveFixture[]): Pool {
  const pool = makePool();

  pool.query.mockImplementation((rawSql: unknown) => {
    const sql = String(rawSql);

    if (sql.includes("lore.repos") && /^\s*SELECT\b/i.test(sql)) {
      return Promise.resolve({ rows: answerRepoGaugeSql(sql, repos) });
    }

    return Promise.resolve({ rows: [] });
  });

  return pool as unknown as Pool;
}

function answerRepoGaugeSql(
  sql: string,
  repos: RepoMoveFixture[],
): Record<string, unknown>[] {
  const webhookUnmoved = repos.filter((repo) => !repo.webhook_moved).length;
  const workflowUnmoved = repos.filter((repo) => !repo.workflow_moved).length;

  if (!/\bcount\s*\(/i.test(sql)) {
    return repos.map((repo) => ({ ...repo }));
  }

  const aliased = parseAliasedCounts(sql, webhookUnmoved, workflowUnmoved);

  if (Object.keys(aliased).length > 0) {
    return [aliased];
  }

  const single = singleCountValue(sql, webhookUnmoved, workflowUnmoved);

  return [{ count: single, total: single }];
}

function parseAliasedCounts(
  sql: string,
  webhookUnmoved: number,
  workflowUnmoved: number,
): Record<string, number> {
  const counts: Record<string, number> = {};
  const selectHead = sql.slice(0, sql.search(/\bFROM\b/i));

  for (const part of selectHead.split(",")) {
    const aliasMatch = /\bAS\s+"?([a-zA-Z_][a-zA-Z0-9_]*)"?\s*$/i.exec(part);

    if (aliasMatch) {
      counts[aliasMatch[1]] = partCountValue(
        part,
        webhookUnmoved,
        workflowUnmoved,
      );
    }
  }

  return counts;
}

function partCountValue(
  fragment: string,
  webhookUnmoved: number,
  workflowUnmoved: number,
): number {
  if (fragment.includes("webhook_moved")) {
    return webhookUnmoved;
  }

  if (fragment.includes("workflow_moved")) {
    return workflowUnmoved;
  }

  return 0;
}

function singleCountValue(
  sql: string,
  webhookUnmoved: number,
  workflowUnmoved: number,
): number {
  if (sql.includes("webhook_moved")) {
    return webhookUnmoved;
  }

  if (sql.includes("workflow_moved")) {
    return workflowUnmoved;
  }

  return 0;
}

function installOidcFetch(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();

    if (url.startsWith("http://127.0.0.1:")) {
      return ORIGINAL_FETCH(input, init);
    }

    return oidcResponseFor(new URL(url));
  }) as typeof fetch;
}

function oidcResponseFor(parsed: URL): Response {
  if (parsed.origin !== ISSUER) {
    return new Response("not found", { status: 404 });
  }

  if (parsed.pathname === "/.well-known/openid-configuration") {
    return jsonResponse({
      issuer: parsed.origin,
      jwks_uri: `${parsed.origin}/.well-known/jwks`,
    });
  }

  if (parsed.pathname === "/.well-known/jwks") {
    return jsonResponse({ keys: [TRUSTED_JWK] });
  }

  return new Response("not found", { status: 404 });
}

function baseClaims(nowSec: number): Record<string, unknown> {
  return {
    iss: ISSUER,
    aud: API_URL,
    sub: "repo:acme/app:ref:refs/heads/main",
    repository: "acme/app",
    repository_id: "1001",
    repository_owner: "acme",
    repository_owner_id: "2001",
    ref: "refs/heads/main",
    ref_type: "branch",
    event_name: "push",
    repository_visibility: "private",
    iat: nowSec - 30,
    nbf: nowSec - 30,
    exp: nowSec + 300,
  };
}

function signJwt(
  claims: Record<string, unknown>,
  privateKey = TRUSTED_KEYS.privateKey,
): string {
  const header = toBase64Url(
    JSON.stringify({ alg: "RS256", typ: "JWT", kid: "k1" }),
  );
  const payload = toBase64Url(JSON.stringify(claims));
  const signingInput = `${header}.${payload}`;
  const signature = createSign("RSA-SHA256")
    .update(signingInput)
    .sign(privateKey)
    .toString("base64url");

  return `${signingInput}.${signature}`;
}

function toBase64Url(input: string): string {
  return Buffer.from(input).toString("base64url");
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function scrapeMetrics(port: number): Promise<MetricFamily[]> {
  const response = await ORIGINAL_FETCH(`http://127.0.0.1:${port}/metrics`, {
    signal: AbortSignal.timeout(5_000),
  });
  const body = await response.text();

  return parsePrometheusMetrics(body);
}

function parsePrometheusMetrics(text: string): MetricFamily[] {
  const kinds = new Map<string, "counter" | "gauge">();
  const samples = new Map<string, MetricSample[]>();

  for (const rawLine of text.split(/\r?\n/)) {
    parseMetricLine(rawLine.trim(), kinds, samples);
  }

  return [...kinds.entries()].map(([name, kind]) => ({
    name,
    kind,
    samples: samples.get(name) ?? [],
  }));
}

function parseMetricLine(
  line: string,
  kinds: Map<string, "counter" | "gauge">,
  samples: Map<string, MetricSample[]>,
): void {
  if (!line) {
    return;
  }

  if (line.startsWith("# TYPE ")) {
    recordMetricType(line, kinds);

    return;
  }

  if (!line.startsWith("#")) {
    recordSampleLine(line, samples);
  }
}

function recordMetricType(
  line: string,
  kinds: Map<string, "counter" | "gauge">,
): void {
  const [, , name, kind] = line.split(/\s+/);

  if (isMetricKind(kind) && name) {
    kinds.set(name, kind);
  }
}

function isMetricKind(kind: string | undefined): kind is "counter" | "gauge" {
  return kind === "counter" || kind === "gauge";
}

function recordSampleLine(
  line: string,
  samples: Map<string, MetricSample[]>,
): void {
  const match =
    /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+([0-9.eE+-]+)/.exec(line);

  if (!match) {
    return;
  }
  const name = match[1];
  const list = samples.get(name) ?? [];

  list.push({ labels: parseLabels(match[2] ?? ""), value: Number(match[3]) });
  samples.set(name, list);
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

function identityRefusalDeltas(
  baseline: MetricFamily[],
  after: MetricFamily[],
): number[] {
  const beforeMap = new Map(
    baseline
      .filter((family) => family.kind === "counter")
      .map((family) => [family.name, identitySeriesSum(family)]),
  );

  return after
    .filter(
      (family) =>
        family.kind === "counter" && family.name !== "lore_http_requests_total",
    )
    .map(
      (family) => identitySeriesSum(family) - (beforeMap.get(family.name) ?? 0),
    )
    .filter((delta) => delta > 0);
}

function identitySeriesSum(family: MetricFamily): number {
  const samples =
    family.name === "lore_auth_refusals_total"
      ? family.samples.filter(
          (sample) => sample.labels.reason !== "invalid_token",
        )
      : family.samples;

  return samples.reduce((sum, sample) => sum + sample.value, 0);
}

function findCallerCounter(families: MetricFamily[]): MetricFamily | undefined {
  return families.find(
    (family) =>
      family.kind === "counter" &&
      family.name !== "lore_http_requests_total" &&
      sampleValueForLabel(family, "lore-cli/1.0") !== null,
  );
}

function sampleValueForLabel(
  family: MetricFamily,
  targetValue: string,
): number | null {
  const matched = family.samples.find((sample) =>
    Object.values(sample.labels).includes(targetValue),
  );

  return matched ? matched.value : null;
}

function positiveGaugeValues(families: MetricFamily[]): number[] {
  return families
    .filter(
      (family) => family.kind === "gauge" && family.name !== "target_info",
    )
    .flatMap((family) => family.samples)
    .map((sample) => sample.value)
    .filter((value) => value > 0);
}
