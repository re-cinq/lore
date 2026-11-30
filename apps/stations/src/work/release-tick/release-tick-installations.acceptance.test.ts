import { generateKeyPairSync } from "node:crypto";
import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initPool, resetPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import {
  useMirrorOwner,
  useRunStarts,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { PgRunStartStore } from "@re-cinq/lore-shared/floor/run-starts-pg.js";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import { runReleaseTick } from "./run.js";

const SECONDARY_ORG = "secondary-org";
const SOURCE_REPO = `${SECONDARY_ORG}/app`;
const SECONDARY_INSTALLATION_ID = "81111111";
const FALLBACK_INSTALLATION_ID = "99999999";
const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");
const RELEASE_SHA = "sha-head-1";
const PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();
const ENV_KEYS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_INSTALLATION_ID",
  "FLOOR_API_URL",
  "FLOOR_SERVICE_TOKEN",
  "LORE_DB_HOST",
  "LORE_DB_PORT",
  "LORE_DB_NAME",
  "LORE_DB_USER",
] as const;
const SAVED_ENV = new Map<string, string | undefined>();

describe("release-tick per-owner installation routing (FR-557, FR-561, FR-572)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useRunStarts(null);
    useMirrorOwner(null);
    resetPool();
    restoreEnv();
  });

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-557",
  })(
    "routes release tick head lookup through each repository owner's recorded installation",
    async () => {
      await arrangeReleaseTick(FALLBACK_INSTALLATION_ID);
      const recorded = stubTickFetch();
      const summary = await runReleaseTick();

      expect({
        summary,
        authByRoute: recorded.authByRoute,
      }).toEqual({
        summary: "started 1 of 1 due repo(s)",
        authByRoute: {
          [`GET /repos/${SOURCE_REPO}`]: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          [`GET /repos/${SOURCE_REPO}/git/ref/heads%2Fmain`]: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
        },
      });
    },
    30_000,
  );

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-572",
  })(
    "resolves release tick through PgGithubInstallations when GITHUB_APP_INSTALLATION_ID is unset",
    async () => {
      await arrangeReleaseTick(undefined);
      const recorded = stubTickFetch();
      const summary = await runReleaseTick();

      expect({
        summary,
        authByRoute: recorded.authByRoute,
      }).toEqual({
        summary: "started 1 of 1 due repo(s)",
        authByRoute: {
          [`GET /repos/${SOURCE_REPO}`]: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          [`GET /repos/${SOURCE_REPO}/git/ref/heads%2Fmain`]: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
        },
      });
    },
    30_000,
  );

  it("starts no release and mints no fallback token when minting the owner installation token fails", async () => {
    await arrangeReleaseTick(FALLBACK_INSTALLATION_ID);
    const recorded = stubTickFetch({
      failTokenFor: SECONDARY_INSTALLATION_ID,
    });
    const summary = await runReleaseTick();

    expect({
      summary,
      minted: recorded.minted,
    }).toEqual({
      summary: "started 0 of 1 due repo(s)",
      minted: [SECONDARY_INSTALLATION_ID],
    });
  }, 30_000);
});

async function arrangeReleaseTick(
  fallbackInstallationId: string | undefined,
): Promise<void> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-20T21:00:00.000Z"));
  configureEnv(fallbackInstallationId);
  const pool = initPool();

  useMirrorOwner(async () => null);
  useRunStarts(new PgRunStartStore(pool));
  stubPoolQueries(await seedInstallations(), [SOURCE_REPO]);
}

async function seedInstallations(): Promise<InMemoryGithubInstallations> {
  const store = new InMemoryGithubInstallations(() => INSTALLED_AT);

  await store.upsert({
    installationId: SECONDARY_INSTALLATION_ID,
    accountLogin: SECONDARY_ORG,
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });

  return store;
}

function stubPoolQueries(
  installations: InMemoryGithubInstallations,
  repos: string[],
): void {
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation(((
    sqlOrConfig: unknown,
    params?: unknown[],
  ) =>
    answerPoolQuery(
      installations,
      repos,
      normalizeQuery(sqlOrConfig, params),
    )) as never);
}

function normalizeQuery(
  sqlOrConfig: unknown,
  params?: unknown[],
): { text: string; params: unknown[] } {
  if (typeof sqlOrConfig === "string") {
    return { text: sqlOrConfig, params: params ?? [] };
  }

  return sqlOrConfig as { text: string; params: unknown[] };
}

async function answerPoolQuery(
  installations: InMemoryGithubInstallations,
  repos: string[],
  query: { text: string; params: unknown[] },
) {
  if (query.text.includes("FROM lore.repos")) {
    return answerReposQuery(repos, query);
  }

  if (query.text.includes("FROM lore.github_installations")) {
    return answerInstallationQuery(installations, query);
  }

  return { rows: [], rowCount: 0 };
}

function answerReposQuery(
  repos: string[],
  query: { text: string; params: unknown[] },
) {
  if (query.text.includes("onboarding_pr_merged = true")) {
    return onboardedReposRows(repos);
  }

  if (query.text.includes("SELECT github_id FROM lore.repos")) {
    const repo = String(query.params[0] ?? "");

    return repos.includes(repo)
      ? { rows: [{ github_id: "2001" }], rowCount: 1 }
      : { rows: [], rowCount: 0 };
  }

  return { rows: [], rowCount: 0 };
}

function onboardedReposRows(repos: string[]) {
  const settings = {
    release: {
      enabled: true,
      days: [0, 1, 2, 3, 4, 5, 6],
      time: "09:00",
      timezone: "UTC",
    },
  };

  return {
    rows: repos.map((full_name) => ({ full_name, settings })),
    rowCount: repos.length,
  };
}

async function answerInstallationQuery(
  installations: InMemoryGithubInstallations,
  query: { text: string; params: unknown[] },
) {
  const found = query.text.includes("lower(account_login) = lower($1)")
    ? await installations.findByAccount(String(query.params[0] ?? ""))
    : null;
  const rows = found ? [toInstallationRow(found)] : [];

  return { rows, rowCount: rows.length };
}

function toInstallationRow(row: {
  installationId: string;
  accountLogin: string;
  accountType: string;
  repositorySelection: string;
  suspendedAt: Date | null;
  installedAt: Date;
  updatedAt: Date;
}) {
  return {
    installation_id: row.installationId,
    account_login: row.accountLogin,
    account_type: row.accountType,
    repository_selection: row.repositorySelection,
    suspended_at: row.suspendedAt,
    installed_at: row.installedAt,
    updated_at: row.updatedAt,
  };
}

interface TickFetchCapture {
  authByRoute: Record<string, string>;
  minted: string[];
  failTokenFor?: string;
}

function stubTickFetch(opts: { failTokenFor?: string } = {}): TickFetchCapture {
  const capture: TickFetchCapture = {
    authByRoute: {},
    minted: [],
    failTokenFor: opts.failTokenFor,
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = requestUrl(input);

      if (url.hostname === "floor.test") {
        return floorStartResponse();
      }

      return answerGithubFetch(
        url,
        methodOf(input, init),
        authOf(input, init),
        capture,
      );
    }),
  );

  return capture;
}

function requestUrl(input: string | URL | Request): URL {
  if (typeof input === "string") {
    return new URL(input);
  }

  if (input instanceof Request) {
    return new URL(input.url);
  }

  return new URL(input.toString());
}

function floorStartResponse(): Response {
  return jsonResponse(200, {
    run: {
      id: "run-rel-1",
      lineId: "release",
      lineHash: "h1",
      repo: `github.com/${SOURCE_REPO}`,
      subjectKey: `release_key:${SOURCE_REPO}:${RELEASE_SHA}`,
      startItems: {},
      outcome: null,
      reason: null,
      createdAt: "2026-11-20T21:00:00.000Z",
      finishedAt: null,
    },
    joined: false,
  });
}

function answerGithubFetch(
  url: URL,
  method: string,
  auth: string,
  capture: TickFetchCapture,
): Response {
  const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
    url.pathname,
  );

  if (tokenMatch) {
    return mintInstallationToken(tokenMatch[1], capture);
  }

  const routeKey = `${method} ${url.pathname}`;

  capture.authByRoute[routeKey] = auth;

  return githubRouteResponse(routeKey);
}

function mintInstallationToken(
  installationId: string,
  capture: TickFetchCapture,
): Response {
  capture.minted.push(installationId);

  if (capture.failTokenFor === installationId) {
    return new Response(JSON.stringify({ message: "token mint failed" }), {
      status: 403,
      headers: { "content-type": "application/json" },
    });
  }

  return jsonResponse(201, {
    token: `ghs_inst_${installationId}`,
    expires_at: "2099-01-01T00:00:00Z",
  });
}

function githubRouteResponse(routeKey: string): Response {
  if (routeKey === `GET /repos/${SOURCE_REPO}`) {
    return jsonResponse(200, { default_branch: "main" });
  }

  if (routeKey === `GET /repos/${SOURCE_REPO}/git/ref/heads%2Fmain`) {
    return jsonResponse(200, { object: { sha: RELEASE_SHA } });
  }

  return jsonResponse(404, { message: routeKey });
}

function configureEnv(fallbackInstallationId: string | undefined): void {
  for (const key of ENV_KEYS) {
    if (!SAVED_ENV.has(key)) {
      SAVED_ENV.set(key, process.env[key]);
    }
  }
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
  setOptionalEnv("GITHUB_APP_INSTALLATION_ID", fallbackInstallationId);
  process.env.FLOOR_API_URL = "http://floor.test";
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.LORE_DB_HOST = "release-tick-installations.invalid";
  process.env.LORE_DB_PORT = "5432";
  process.env.LORE_DB_NAME = "lore";
  process.env.LORE_DB_USER = "lore";
}

function restoreEnv(): void {
  for (const [key, value] of SAVED_ENV) {
    setOptionalEnv(key, value);
  }
  SAVED_ENV.clear();
}

function setOptionalEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];

    return;
  }
  process.env[key] = value;
}

function methodOf(input: string | URL | Request, init?: RequestInit): string {
  const raw = init?.method ?? (input instanceof Request ? input.method : "GET");

  return raw.toUpperCase();
}

function authOf(input: string | URL | Request, init?: RequestInit): string {
  const headers =
    init?.headers ?? (input instanceof Request ? input.headers : undefined);

  return headers ? (new Headers(headers).get("authorization") ?? "") : "";
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
