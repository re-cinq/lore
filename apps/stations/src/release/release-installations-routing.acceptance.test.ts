import { generateKeyPairSync } from "node:crypto";
import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Tools } from "@re-cinq/floor-station";
import { initPool, resetPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import { InMemoryMirrorPush } from "@re-cinq/lore-shared/project/workspace/mirror-push-memory.js";
import {
  collectDeps,
  githubReleaseDeps,
  publishDeps,
  tagDeps,
} from "./deps.js";
import { releaseCollectHandle } from "./collect/station.js";
import { releaseGithubReleaseHandle } from "./github-release/station.js";
import { releasePublishHandle } from "./publish/station.js";
import { releaseTagHandle } from "./tag/station.js";
import { runCoordinates } from "../test-helpers/brief.fixtures.js";

const SECONDARY_ORG = "secondary-org";
const MIRROR_ORG = "mirror-org";
const SOURCE_REPO = `${SECONDARY_ORG}/app`;
const MIRROR_REPO = `${MIRROR_ORG}/app-mirror`;
const SECONDARY_INSTALLATION_ID = "81111111";
const MIRROR_INSTALLATION_ID = "82222222";
const FALLBACK_INSTALLATION_ID = "99999999";
const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");
const RELEASE_SHA = "sha-head-1";
const RELEASE_VERSION = "v0.1.0";
const PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();
const ENV_KEYS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_INSTALLATION_ID",
  "LORE_DB_HOST",
  "LORE_DB_PORT",
  "LORE_DB_NAME",
  "LORE_DB_USER",
] as const;
const SAVED_ENV = new Map<string, string | undefined>();

describe("stations release per-owner installation routing (FR-557, FR-561, FR-572)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetPool();
    restoreEnv();
  });

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-557",
  })(
    "routes release collect, tag, cross-org publish, and GitHub release through each repository owner's recorded installation",
    async () => {
      configureEnv(FALLBACK_INSTALLATION_ID);
      initPool();
      stubPoolQueries(await seedInstallations(), [SOURCE_REPO]);
      const recorded = stubReleaseFetch();
      const outcomes = await runReleaseStations();

      expect({
        ...outcomes,
        authByRoute: recorded.authByRoute,
      }).toEqual({
        collectedOutcome: "success",
        taggedOutcome: "success",
        publishedOutcome: "success",
        githubReleasedOutcome: "success",
        authByRoute: {
          [`GET /repos/${SOURCE_REPO}`]: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          [`GET /repos/${SOURCE_REPO}/commits`]: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          [`GET /repos/${SOURCE_REPO}/tags`]: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          [`GET /repos/${MIRROR_REPO}/tags`]: `token ghs_inst_${MIRROR_INSTALLATION_ID}`,
          [`GET /repos/${SOURCE_REPO}/pulls`]: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          [`GET /repos/${SOURCE_REPO}/issues`]: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          [`POST /repos/${SOURCE_REPO}/git/refs`]: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          [`GET /repos/${MIRROR_REPO}/actions/variables/LORE_MIRROR`]: `token ghs_inst_${MIRROR_INSTALLATION_ID}`,
          [`GET /repos/${MIRROR_REPO}/releases/tags/${RELEASE_VERSION}`]: `token ghs_inst_${MIRROR_INSTALLATION_ID}`,
          [`POST /repos/${MIRROR_REPO}/releases`]: `token ghs_inst_${MIRROR_INSTALLATION_ID}`,
        },
      });
    },
    30_000,
  );

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-572",
  })(
    "resolves release workflows through PgGithubInstallations when GITHUB_APP_INSTALLATION_ID is unset",
    async () => {
      configureEnv(undefined);
      initPool();
      stubPoolQueries(await seedInstallations(), [SOURCE_REPO]);
      const recorded = stubReleaseFetch();
      const tagged = await releaseTagHandle(tagDeps())(
        stationBrief({ release_repo: SOURCE_REPO, release_sha: RELEASE_SHA }),
        stationTools('{"bump":"patch"}'),
      );

      expect({
        taggedOutcome: tagged.outcome,
        authByRoute: recorded.authByRoute,
      }).toEqual({
        taggedOutcome: "success",
        authByRoute: {
          [`GET /repos/${SOURCE_REPO}/tags`]: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          [`POST /repos/${SOURCE_REPO}/git/refs`]: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
        },
      });
    },
    30_000,
  );

  it("refuses release tagging without falling back to GITHUB_APP_INSTALLATION_ID when minting the owner installation token fails", async () => {
    configureEnv(FALLBACK_INSTALLATION_ID);
    initPool();
    stubPoolQueries(await seedInstallations(), [SOURCE_REPO]);
    const recorded = stubReleaseFetch({
      failTokenFor: SECONDARY_INSTALLATION_ID,
    });
    const tagged = await releaseTagHandle(tagDeps())(
      stationBrief({ release_repo: SOURCE_REPO, release_sha: RELEASE_SHA }),
      stationTools('{"bump":"patch"}'),
    );

    expect({
      tagged,
      minted: recorded.minted,
    }).toEqual({
      tagged: {
        outcome: "failed",
        error: expect.stringContaining("token mint failed"),
      },
      minted: [SECONDARY_INSTALLATION_ID],
    });
  }, 30_000);
});

async function runReleaseStations() {
  const collected = await releaseCollectHandle(collectDeps())(
    stationBrief({ release_repo: SOURCE_REPO }),
    stationTools(),
  );
  const tagged = await releaseTagHandle(tagDeps())(
    stationBrief({ release_repo: SOURCE_REPO, release_sha: RELEASE_SHA }),
    stationTools('{"bump":"minor"}'),
  );
  const mirrorPush = new InMemoryMirrorPush();
  const published = await releasePublishHandle({
    ...publishDeps(),
    mirrorPush: () => mirrorPush,
  })(
    stationBrief({
      release_repo: SOURCE_REPO,
      release_sha: RELEASE_SHA,
      release_version: RELEASE_VERSION,
    }),
    stationTools(),
  );
  const githubReleased = await releaseGithubReleaseHandle(githubReleaseDeps())(
    stationBrief({
      release_repo: SOURCE_REPO,
      release_sha: RELEASE_SHA,
      release_version: RELEASE_VERSION,
      release_notes: "https://floor.test/blobs/notes",
      published_to: MIRROR_REPO,
    }),
    stationTools("Adds multi-org release routing."),
  );

  return {
    collectedOutcome: collected.outcome,
    taggedOutcome: tagged.outcome,
    publishedOutcome: published.outcome,
    githubReleasedOutcome: githubReleased.outcome,
  };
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
  await store.upsert({
    installationId: MIRROR_INSTALLATION_ID,
    accountLogin: MIRROR_ORG,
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
  if (!query.text.includes("SELECT settings FROM lore.repos")) {
    return { rows: [], rowCount: 0 };
  }
  const repo = String(query.params[0] ?? "");

  return repos.includes(repo)
    ? { rows: [{ settings: { public_mirror: MIRROR_REPO } }], rowCount: 1 }
    : { rows: [], rowCount: 0 };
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

interface FetchCapture {
  authByRoute: Record<string, string>;
  minted: string[];
  failTokenFor?: string;
}

function stubReleaseFetch(opts: { failTokenFor?: string } = {}): FetchCapture {
  const capture: FetchCapture = {
    authByRoute: {},
    minted: [],
    failTokenFor: opts.failTokenFor,
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) =>
      answerGithubFetch(
        requestUrl(input),
        methodOf(input, init),
        authOf(input, init),
        capture,
      ),
    ),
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

function answerGithubFetch(
  url: URL,
  method: string,
  auth: string,
  capture: FetchCapture,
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
  capture: FetchCapture,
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
  const routes = new Map<string, () => Response>([
    [
      `GET /repos/${SOURCE_REPO}`,
      () => jsonResponse(200, { default_branch: "main" }),
    ],
    [
      `GET /repos/${SOURCE_REPO}/commits`,
      () =>
        jsonResponse(200, [
          {
            sha: RELEASE_SHA,
            commit: {
              message: "feat: ship",
              committer: { date: "2026-11-20T08:00:00Z" },
            },
          },
        ]),
    ],
    [`GET /repos/${SOURCE_REPO}/tags`, () => jsonResponse(200, [])],
    [`GET /repos/${MIRROR_REPO}/tags`, () => jsonResponse(200, [])],
    [
      `GET /repos/${SOURCE_REPO}/pulls`,
      () =>
        jsonResponse(200, [
          {
            number: 7,
            title: "Ship feature",
            state: "closed",
            merged_at: "2026-11-19T12:00:00Z",
            updated_at: "2026-11-19T12:00:00Z",
            head: { ref: "feat" },
            user: { login: "alice" },
            labels: [],
            html_url: `https://github.com/${SOURCE_REPO}/pull/7`,
          },
        ]),
    ],
    [`GET /repos/${SOURCE_REPO}/issues`, () => jsonResponse(200, [])],
    [
      `POST /repos/${SOURCE_REPO}/git/refs`,
      () =>
        jsonResponse(201, {
          ref: `refs/tags/${RELEASE_VERSION}`,
          object: { sha: RELEASE_SHA },
        }),
    ],
    [
      `GET /repos/${MIRROR_REPO}/actions/variables/LORE_MIRROR`,
      () => jsonResponse(200, { name: "LORE_MIRROR", value: "true" }),
    ],
    [
      `GET /repos/${MIRROR_REPO}/releases/tags/${RELEASE_VERSION}`,
      () => jsonResponse(404, { message: "Not Found" }),
    ],
    [
      `POST /repos/${MIRROR_REPO}/releases`,
      () =>
        jsonResponse(201, {
          id: 9,
          tag_name: RELEASE_VERSION,
          name: RELEASE_VERSION,
          body: "Adds multi-org release routing.",
          draft: false,
          html_url: `https://github.com/${MIRROR_REPO}/releases/tag/${RELEASE_VERSION}`,
        }),
    ],
  ]);

  return routes.get(routeKey)?.() ?? jsonResponse(404, { message: routeKey });
}

function stationBrief(needs: Record<string, string>) {
  return {
    visitId: "0b0e6b1e-0000-4000-8000-000000000099",
    ...runCoordinates,
    iteration: 1,
    needs,
  };
}

function stationTools(content = ""): Tools {
  const tools = {
    read: () => Promise.resolve(Buffer.from(content)),
    produce: () => Promise.resolve(),
    modelCall: () => Promise.resolve(),
    start: () => Promise.reject(new Error("unexpected start")),
    signal: new AbortController().signal,
  };

  return tools;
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
  process.env.LORE_DB_HOST = "release-installations.invalid";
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
