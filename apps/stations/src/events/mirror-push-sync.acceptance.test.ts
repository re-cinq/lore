import { generateKeyPairSync } from "node:crypto";
import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initPool, resetPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import type { GithubInstallationsRepository } from "@re-cinq/lore-shared/project/github-installations/github-installations-port.js";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import { buildStationHandlers } from "./handlers.js";
import { withProductionMirrorDrop } from "./mirror-push-sync.js";

const PRIVATE_ORG = "private-org";
const PUBLIC_ORG = "public-org";
const PRIVATE_REPO = `${PRIVATE_ORG}/app`;
const MIRROR_REPO = `${PUBLIC_ORG}/app-mirror`;
const PRIVATE_INSTALLATION_ID = "81111111";
const PUBLIC_INSTALLATION_ID = "82222222";
const FALLBACK_INSTALLATION_ID = "99999999";
const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");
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
  "FLOOR_API_URL",
] as const;
const SAVED_ENV = new Map<string, string | undefined>();

describe("mirror-push-sync per-owner installation routing", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetPool();
    restoreEnv();
  });

  it("registers buildStationHandlers without an initialized pool and resolves the mirror owner's installation on github.push", async () => {
    resetPool();
    configureEnv();
    const handlers = buildStationHandlers();

    initPool();
    const installations = await seedInstallations();

    stubPoolQueries(installations);
    const recorded = stubGitHubFetch();
    const pushHandler = handlers.get("github.push");

    await pushHandler?.({ repo: MIRROR_REPO, branch: "feature" });

    expect({
      hasPushHandler: typeof pushHandler,
      authByRoute: recorded.authByRoute,
    }).toEqual({
      hasPushHandler: "function",
      authByRoute: {
        [`GET /repos/${MIRROR_REPO}`]: `token ghs_inst_${PUBLIC_INSTALLATION_ID}`,
      },
    });
  });

  it("wires withProductionMirrorDrop lazily without touching getPool and reads mirror defaultBranch via the mirror owner's installation", async () => {
    resetPool();
    configureEnv();
    const handlers = withProductionMirrorDrop(
      new Map([["github.push", async () => undefined]]),
      async (repo) => (repo === MIRROR_REPO ? PRIVATE_REPO : null),
    );

    initPool();
    const installations = await seedInstallations();

    stubPoolQueries(installations);
    const recorded = stubGitHubFetch();

    await handlers.get("github.push")?.({
      repo: MIRROR_REPO,
      branch: "feature",
    });

    expect(recorded.authByRoute).toEqual({
      [`GET /repos/${MIRROR_REPO}`]: `token ghs_inst_${PUBLIC_INSTALLATION_ID}`,
    });
  });

  it("rejects a github.push to the mirror's default branch and calls no GitHub API when the installation registry fails", async () => {
    resetPool();
    configureEnv();
    const handlers = withProductionMirrorDrop(
      new Map([["github.push", async () => undefined]]),
      async (repo) => (repo === MIRROR_REPO ? PRIVATE_REPO : null),
      failingInstallations,
    );

    initPool();
    stubPoolQueries(await seedInstallations());
    const fetchSpy = vi.fn(async () =>
      jsonResponse(500, { message: "unexpected" }),
    );

    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      handlers.get("github.push")?.({ repo: MIRROR_REPO, branch: "main" }),
    ).rejects.toThrow("installations registry unavailable");
    expect(fetchSpy.mock.calls).toEqual([]);
  });
});

function failingInstallations(): GithubInstallationsRepository {
  const unavailable = () =>
    Promise.reject(new Error("installations registry unavailable"));

  return {
    upsert: unavailable,
    findByAccount: unavailable,
    remove: unavailable,
    list: unavailable,
  };
}

function configureEnv(): void {
  for (const key of ENV_KEYS) {
    if (!SAVED_ENV.has(key)) {
      SAVED_ENV.set(key, process.env[key]);
    }
  }
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
  process.env.GITHUB_APP_INSTALLATION_ID = FALLBACK_INSTALLATION_ID;
  process.env.LORE_DB_HOST = "mirror-push-test.invalid";
  process.env.LORE_DB_PORT = "5432";
  process.env.LORE_DB_NAME = "lore";
  process.env.LORE_DB_USER = "lore";
  delete process.env.FLOOR_API_URL;
}

function restoreEnv(): void {
  for (const [key, value] of SAVED_ENV) {
    if (value === undefined) {
      delete process.env[key];
      continue;
    }
    process.env[key] = value;
  }
  SAVED_ENV.clear();
}

async function seedInstallations(): Promise<InMemoryGithubInstallations> {
  const store = new InMemoryGithubInstallations(() => INSTALLED_AT);

  await store.upsert({
    installationId: PRIVATE_INSTALLATION_ID,
    accountLogin: PRIVATE_ORG,
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });
  await store.upsert({
    installationId: PUBLIC_INSTALLATION_ID,
    accountLogin: PUBLIC_ORG,
    accountType: "Organization",
    repositorySelection: "selected",
    suspendedAt: null,
  });

  return store;
}

function stubPoolQueries(installations: InMemoryGithubInstallations): void {
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation(((
    sqlOrConfig: string | { text: string; values?: unknown[] },
    values?: unknown[],
  ) =>
    answerPoolQuery(
      installations,
      queryPayload(sqlOrConfig, values),
    )) as unknown as typeof pg.Pool.prototype.query);
}

function queryPayload(
  sqlOrConfig: string | { text: string; values?: unknown[] },
  values: unknown[] = [],
): { text: string; params: unknown[] } {
  if (typeof sqlOrConfig === "string") {
    return { text: sqlOrConfig, params: values };
  }

  return { text: sqlOrConfig.text, params: sqlOrConfig.values ?? [] };
}

async function answerPoolQuery(
  installations: InMemoryGithubInstallations,
  query: { text: string; params: unknown[] },
) {
  if (query.text.includes("lore.github_installations")) {
    return queryInstallations(installations, query.text, query.params);
  }

  if (query.text.includes("FROM lore.repos")) {
    return queryMirrorOwner(query.params);
  }

  return { rows: [] };
}

function queryMirrorOwner(params: unknown[]) {
  if (String(params[0]).toLowerCase() === MIRROR_REPO.toLowerCase()) {
    return { rows: [{ full_name: PRIVATE_REPO }] };
  }

  return { rows: [] };
}

async function queryInstallations(
  installations: InMemoryGithubInstallations,
  text: string,
  params: unknown[],
) {
  if (text.includes("lower(account_login) = lower($1)")) {
    const found = await installations.findByAccount(String(params[0]));

    return { rows: found ? [toRow(found)] : [] };
  }

  return { rows: (await installations.list()).map(toRow) };
}

function toRow(row: {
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

function stubGitHubFetch() {
  const authByRoute: Record<string, string> = {};

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const method = requestMethod(input, init);
      const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
        url.pathname,
      );

      if (tokenMatch) {
        return jsonResponse(201, {
          token: `ghs_inst_${tokenMatch[1]}`,
          expires_at: "2099-01-01T00:00:00Z",
        });
      }

      authByRoute[`${method} ${url.pathname}`] = authorizationOf(input, init);

      return routeGitHubResponse(method, url.pathname);
    }),
  );

  return { authByRoute };
}

function routeGitHubResponse(method: string, pathname: string): Response {
  if (method === "GET" && pathname === `/repos/${MIRROR_REPO}`) {
    return jsonResponse(200, { default_branch: "main" });
  }

  return jsonResponse(404, { message: `Unhandled ${method} ${pathname}` });
}

function requestMethod(
  input: string | URL | Request,
  init?: RequestInit,
): string {
  if (init?.method) {
    return init.method.toUpperCase();
  }

  if (input instanceof Request) {
    return input.method.toUpperCase();
  }

  return "GET";
}

function authorizationOf(
  input: string | URL | Request,
  init?: RequestInit,
): string {
  const headers = requestHeaders(input, init);

  return headers ? (new Headers(headers).get("authorization") ?? "") : "";
}

function requestHeaders(
  input: string | URL | Request,
  init?: RequestInit,
): HeadersInit | undefined {
  if (init?.headers) {
    return init.headers;
  }

  return input instanceof Request ? input.headers : undefined;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
