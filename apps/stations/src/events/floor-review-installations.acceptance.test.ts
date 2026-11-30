import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { generateKeyPairSync } from "node:crypto";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getPool,
  initPool,
  resetPool,
} from "@re-cinq/lore-shared/db/pg-pool.js";
import {
  useMirrorOwner,
  useRunStarts,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { PgRunStartStore } from "@re-cinq/lore-shared/floor/run-starts-pg.js";
import { mapGitHubEvent } from "@re-cinq/lore-shared/project/events/github-map.js";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import { buildStationHandlers } from "./handlers.js";

const FLOOR_URL = "http://floor.test";
const SECONDARY_ORG = "secondary-org";
const REPO = `${SECONDARY_ORG}/gated`;
const SECONDARY_INSTALLATION_ID = "81111111";
const FALLBACK_INSTALLATION_ID = "99999999";
const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

describe("floor-review-handlers per-owner installation routing (FR-557)", () => {
  beforeEach(() => {
    configureEnv();
    initPool();
    useMirrorOwner(async () => null);
    useRunStarts(new PgRunStartStore(getPool()));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useRunStarts(null);
    useMirrorOwner(null);
    resetPool();
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-557",
  })(
    "checks PR author permission through the repository owner's recorded installation rather than GITHUB_APP_INSTALLATION_ID",
    async () => {
      const installations = await seedInstallations();

      stubDb(installations);
      const starts: string[] = [];
      const permissionAuths: string[] = [];

      globalThis.fetch = createStationsFetch(starts, permissionAuths);
      const [mapped] = mapGitHubEvent(
        "pull_request",
        {
          action: "opened",
          repository: { full_name: REPO },
          pull_request: {
            number: 7,
            user: { id: 789, login: "maintainer" },
          },
          sender: { id: 789, login: "maintainer" },
        },
        "del-secondary-789",
      );

      await buildStationHandlers().get(mapped.eventName)?.(mapped.params);

      expect({
        permissionAuths,
        starts,
      }).toEqual({
        permissionAuths: [`token ghs_inst_${SECONDARY_INSTALLATION_ID}`],
        starts: ["/assembly-lines/code-review/start"],
      });
    },
    30_000,
  );
});

describe("floor-review-handlers refuses the review when the owner's installation does not grant write (FR-090, FR-561)", () => {
  beforeEach(() => {
    configureEnv();
    initPool();
    useMirrorOwner(async () => null);
    useRunStarts(new PgRunStartStore(getPool()));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useRunStarts(null);
    useMirrorOwner(null);
    resetPool();
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it("starts no review when the owner's installation reports read, even though the fallback installation would report write", async () => {
    stubDb(await seedInstallations());
    const starts: string[] = [];
    const permissionAuths: string[] = [];

    globalThis.fetch = createStationsFetch(starts, permissionAuths, (auth) =>
      jsonResponse({
        permission:
          auth === `token ghs_inst_${FALLBACK_INSTALLATION_ID}`
            ? "write"
            : "read",
      }),
    );

    await deliverOpened();

    expect({ permissionAuths, starts }).toEqual({
      permissionAuths: [`token ghs_inst_${SECONDARY_INSTALLATION_ID}`],
      starts: [],
    });
  }, 30_000);

  it("starts no review, and mints no fallback token, when the installation registry lookup errors", async () => {
    stubDb(await seedInstallations(), { installationsError: true });
    const starts: string[] = [];
    const permissionAuths: string[] = [];
    const minted: string[] = [];

    globalThis.fetch = createStationsFetch(
      starts,
      permissionAuths,
      WRITE_ANSWER,
      minted,
    );

    await deliverOpened().catch(() => undefined);

    expect({ minted, permissionAuths, starts }).toEqual({
      minted: [],
      permissionAuths: [],
      starts: [],
    });
  }, 30_000);

  it("starts no review when GitHub's permission answer under the owner's installation fails", async () => {
    stubDb(await seedInstallations());
    const starts: string[] = [];
    const permissionAuths: string[] = [];
    const minted: string[] = [];

    globalThis.fetch = createStationsFetch(
      starts,
      permissionAuths,
      () => jsonResponse({ message: "Server Error" }, 500),
      minted,
    );

    await deliverOpened().catch(() => undefined);

    expect({
      fellBackToEnv: minted.includes(FALLBACK_INSTALLATION_ID),
      starts,
    }).toEqual({ fellBackToEnv: false, starts: [] });
  }, 30_000);
});

async function deliverOpened(): Promise<void> {
  const [mapped] = mapGitHubEvent(
    "pull_request",
    {
      action: "opened",
      repository: { full_name: REPO },
      pull_request: {
        number: 7,
        user: { id: 789, login: "maintainer" },
      },
      sender: { id: 789, login: "maintainer" },
    },
    "del-secondary-refusal-789",
  );

  await buildStationHandlers().get(mapped.eventName)?.(mapped.params);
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

function configureEnv(): void {
  delete process.env.GITHUB_TOKEN;
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
  process.env.GITHUB_APP_INSTALLATION_ID = FALLBACK_INSTALLATION_ID;
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.LORE_DB_HOST = "floor-review-installations.invalid";
  process.env.LORE_DB_PORT = "5432";
  process.env.LORE_DB_NAME = "lore";
  process.env.LORE_DB_USER = "lore";
}

function stubDb(
  installations: InMemoryGithubInstallations,
  opts: { installationsError?: boolean } = {},
): void {
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation((async (
    sql: unknown,
    params?: unknown[],
  ) => {
    const text = String(sql);

    enforceTrue(
      !(
        opts.installationsError &&
        text.includes("lower(account_login) = lower($1)")
      ),
      Error,
      "installations registry down",
    );

    if (text.includes("lore.github_installations")) {
      return queryInstallation(installations, text, params ?? []);
    }

    if (text.includes("SELECT settings FROM lore.repos")) {
      return {
        rows: [{ settings: { auto_review: true, review_below_write: false } }],
        rowCount: 1,
      };
    }

    if (text.includes("SELECT github_id FROM lore.repos")) {
      return { rows: [{ github_id: "2001" }], rowCount: 1 };
    }

    return { rows: [], rowCount: 0 };
  }) as never);
}

async function queryInstallation(
  installations: InMemoryGithubInstallations,
  text: string,
  params: unknown[],
) {
  const found = text.includes("lower(account_login) = lower($1)")
    ? await installations.findByAccount(String(params[0] ?? ""))
    : null;
  const rows = found
    ? [
        {
          installation_id: found.installationId,
          account_login: found.accountLogin,
          account_type: found.accountType,
          repository_selection: found.repositorySelection,
          suspended_at: found.suspendedAt,
          installed_at: found.installedAt,
          updated_at: found.updatedAt,
        },
      ]
    : [];

  return { rows, rowCount: rows.length };
}

type PermissionAnswer = (auth: string) => Response;

interface GithubStub {
  permissionAuths: string[];
  permissionAnswer: PermissionAnswer;
  minted: string[];
}

const WRITE_ANSWER: PermissionAnswer = () =>
  jsonResponse({ permission: "write" });

function createStationsFetch(
  starts: string[],
  permissionAuths: string[],
  permissionAnswer: PermissionAnswer = WRITE_ANSWER,
  minted: string[] = [],
): typeof fetch {
  const githubStub: GithubStub = { permissionAuths, permissionAnswer, minted };

  return async (input, init) => {
    const url = requestUrl(input);

    if (url.hostname === "floor.test") {
      return handleFloor(url, requestMethod(input, init), starts);
    }

    if (url.hostname === "api.github.com") {
      return handleGithub(url.pathname, authHeader(input, init), githubStub);
    }

    return new Response("not found", { status: 404 });
  };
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

function requestMethod(
  input: string | URL | Request,
  init?: RequestInit,
): string {
  const fallback = input instanceof Request ? input.method : "GET";

  return (init?.method ?? fallback).toUpperCase();
}

function authHeader(input: string | URL | Request, init?: RequestInit): string {
  const headers =
    init?.headers ?? (input instanceof Request ? input.headers : undefined);

  return headers ? (new Headers(headers).get("authorization") ?? "") : "";
}

function handleFloor(url: URL, method: string, starts: string[]): Response {
  if (method === "GET" && url.pathname === "/assembly-runs") {
    return jsonResponse({ items: [], nextCursor: null });
  }

  if (method === "POST" && url.pathname.endsWith("/start")) {
    starts.push(url.pathname);

    return jsonResponse({
      run: {
        id: "run-review-1",
        lineId: "code-review",
        lineHash: "h1",
        repo: `github.com/${REPO}`,
        subjectKey: `pr_url:https://github.com/${REPO}/pull/7`,
        startItems: {},
        outcome: null,
        reason: null,
        createdAt: "2026-11-26T00:00:00.000Z",
        finishedAt: null,
      },
      joined: false,
    });
  }

  return new Response("not found", { status: 404 });
}

function handleGithub(
  pathname: string,
  auth: string,
  stub: GithubStub,
): Response {
  const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
    pathname,
  );

  if (tokenMatch) {
    return mintInstallationToken(tokenMatch[1], stub.minted);
  }

  if (pathname === `/repos/${REPO}/pulls/7`) {
    return pullResponse();
  }

  if (pathname === `/repos/${REPO}/collaborators/maintainer/permission`) {
    stub.permissionAuths.push(auth);

    return stub.permissionAnswer(auth);
  }

  return defaultGithubGet(pathname);
}

function mintInstallationToken(
  installationId: string,
  minted: string[],
): Response {
  minted.push(installationId);

  return jsonResponse(
    {
      token: `ghs_inst_${installationId}`,
      expires_at: "2099-01-01T00:00:00Z",
    },
    201,
  );
}

function pullResponse(): Response {
  return jsonResponse({
    number: 7,
    title: "External contribution",
    state: "open",
    draft: false,
    html_url: `https://github.com/${REPO}/pull/7`,
    head: { ref: "feat/external", sha: "sha-head-7" },
    base: { ref: "main" },
    user: { id: 789, login: "maintainer" },
  });
}

function defaultGithubGet(pathname: string): Response {
  if (pathname === "/app") {
    return jsonResponse({ slug: "lore-app" });
  }

  return pathname.endsWith("/check-runs")
    ? jsonResponse({ check_runs: [] })
    : jsonResponse([]);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
