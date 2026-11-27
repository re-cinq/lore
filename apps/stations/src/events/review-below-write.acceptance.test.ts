import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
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
import { buildStationHandlers } from "./handlers.js";

const FLOOR_URL = "http://floor.test";
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

interface RepoFixture {
  settings: Record<string, unknown>;
  githubId: string;
}

const REPOS: Record<string, RepoFixture> = {
  "acme/gated": {
    settings: { auto_review: true, review_below_write: false },
    githubId: "2001",
  },
  "acme/default-off": {
    settings: { auto_review: true },
    githubId: "2002",
  },
  "acme/below-write-on": {
    settings: { auto_review: true, review_below_write: true },
    githubId: "2003",
  },
};

let githubQuirks: { permissionStatus?: number; noAuthor?: boolean } = {};

const USERS: Record<number, { login: string; permission: string }> = {
  456: { login: "fork-contributor", permission: "read" },
  789: { login: "maintainer", permission: "write" },
};

describe("Pull-request review gating on review_below_write (FR-090, FR-094)", () => {
  beforeEach(() => {
    configureEnv();
    initPool();
    useMirrorOwner(async () => null);
    useRunStarts(new PgRunStartStore(getPool()));
    stubReposDb();
  });

  afterEach(() => {
    githubQuirks = {};
    vi.restoreAllMocks();
    useRunStarts(null);
    useMirrorOwner(null);
    resetPool();
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-090",
  })(
    "starts no review for a PR author without write when review_below_write is false or omitted, and still starts one when the author has write",
    async () => {
      const gatedStarts = await deliverPullRequestOpened("acme/gated", 456);
      const defaultOffStarts = await deliverPullRequestOpened(
        "acme/default-off",
        456,
      );
      const writerStarts = await deliverPullRequestOpened("acme/gated", 789);

      expect({
        gatedBelowWrite: gatedStarts,
        defaultOffBelowWrite: defaultOffStarts,
        writerOnGated: writerStarts,
      }).toEqual({
        gatedBelowWrite: [],
        defaultOffBelowWrite: [],
        writerOnGated: ["/assembly-lines/code-review/start"],
      });
    },
    30_000,
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-090",
  })(
    "starts a code-review run for a PR author without write when review_below_write is true",
    async () => {
      const starts = await deliverPullRequestOpened("acme/below-write-on", 456);

      expect(starts).toEqual(["/assembly-lines/code-review/start"]);
    },
    30_000,
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-090",
  })(
    "starts no review for a PR author when GitHub's permission lookup fails and review_below_write is off",
    async () => {
      githubQuirks = { permissionStatus: 500 };

      const starts = await deliverPullRequestOpened("acme/gated", 789).catch(
        () => "refused by error" as const,
      );

      expect(starts === "refused by error" ? [] : starts).toEqual([]);
    },
    30_000,
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-090",
  })(
    "starts no review for a pull request GitHub returns with no author when review_below_write is off",
    async () => {
      githubQuirks = { noAuthor: true };

      const starts = await deliverPullRequestOpened("acme/gated", 456).catch(
        () => "refused by error" as const,
      );

      expect(starts === "refused by error" ? [] : starts).toEqual([]);
    },
    30_000,
  );
});

async function deliverPullRequestOpened(
  repo: string,
  authorId: number,
): Promise<string[]> {
  const starts: string[] = [];
  const author = USERS[authorId];
  const [mapped] = mapGitHubEvent(
    "pull_request",
    {
      action: "opened",
      repository: { full_name: repo },
      pull_request: {
        number: 7,
        user: { id: authorId, login: author.login },
      },
      sender: { id: authorId, login: author.login },
    },
    `del-${repo}-${authorId}`,
  );

  globalThis.fetch = createStationsFetch(repo, authorId, starts);
  const handlers = buildStationHandlers();
  const handler = handlers.get(mapped.eventName);

  await handler?.(mapped.params);

  return starts;
}

function configureEnv(): void {
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_APP_PRIVATE_KEY;
  delete process.env.GITHUB_APP_INSTALLATION_ID;
  process.env.GITHUB_TOKEN = "ghp_test_token";
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.LORE_DB_HOST = "review-below-write.invalid";
  process.env.LORE_DB_PORT = "5432";
  process.env.LORE_DB_NAME = "lore";
  process.env.LORE_DB_USER = "lore";
}

function stubReposDb(): void {
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation(((
    sql: unknown,
    params?: unknown[],
  ) => Promise.resolve(queryRepoRows(String(sql), params))) as never);
}

function queryRepoRows(sql: string, params?: unknown[]) {
  const repo = params ? String(params[0]) : "";
  const found = REPOS[repo];

  if (!found) {
    return { rows: [], rowCount: 0 };
  }

  if (sql.includes("SELECT settings FROM lore.repos")) {
    return { rows: [{ settings: found.settings }], rowCount: 1 };
  }

  if (sql.includes("SELECT github_id FROM lore.repos")) {
    return { rows: [{ github_id: found.githubId }], rowCount: 1 };
  }

  return { rows: [], rowCount: 0 };
}

function createStationsFetch(
  repo: string,
  authorId: number,
  starts: string[],
): typeof fetch {
  return async (input, init) => {
    const { url, method } = requestTarget(input, init);

    if (url.hostname === "floor.test") {
      return handleFloor(url, method, repo, starts);
    }

    if (url.hostname === "api.github.com") {
      return handleGithub(url, method, repo, authorId);
    }

    return new Response("not found", { status: 404 });
  };
}

function requestTarget(
  input: string | URL | Request,
  init: RequestInit = {},
): { url: URL; method: string } {
  if (input instanceof Request) {
    return {
      url: new URL(input.url),
      method: (init.method ?? input.method).toUpperCase(),
    };
  }

  return {
    url: new URL(input.toString()),
    method: (init.method ?? "GET").toUpperCase(),
  };
}

function handleFloor(
  url: URL,
  method: string,
  repo: string,
  starts: string[],
): Response {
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
        repo: `github.com/${repo}`,
        subjectKey: `pr_url:https://github.com/${repo}/pull/7`,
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
  url: URL,
  method: string,
  repo: string,
  authorId: number,
): Response {
  if (method !== "GET") {
    return jsonResponse({ id: 1 }, 201);
  }

  return handleGithubGet(url.pathname, repo, authorId);
}

function handleGithubGet(
  pathname: string,
  repo: string,
  authorId: number,
): Response {
  const author = USERS[authorId];

  if (pathname === `/repos/${repo}/pulls/7`) {
    return pullResponse(repo, authorId, author.login);
  }

  if (pathname === `/user/${authorId}`) {
    return jsonResponse({ id: authorId, login: author.login });
  }

  if (pathname.startsWith(`/repos/${repo}/collaborators/`)) {
    return permissionResponse(pathname);
  }

  return pathname.endsWith("/check-runs")
    ? jsonResponse({ check_runs: [] })
    : jsonResponse([]);
}

function pullResponse(repo: string, authorId: number, login: string): Response {
  return jsonResponse({
    number: 7,
    title: "External contribution",
    state: "open",
    draft: false,
    html_url: `https://github.com/${repo}/pull/7`,
    head: { ref: "feat/external", sha: "sha-head-7" },
    base: { ref: "main" },
    user: githubQuirks.noAuthor ? null : { id: authorId, login },
  });
}

function permissionResponse(pathname: string): Response {
  if (githubQuirks.permissionStatus) {
    return jsonResponse(
      { message: "upstream failure" },
      githubQuirks.permissionStatus,
    );
  }
  const login = pathname.split("/collaborators/")[1].split("/")[0];
  const entry = Object.values(USERS).find((u) => u.login === login);

  return jsonResponse({ permission: entry?.permission ?? "none" });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
