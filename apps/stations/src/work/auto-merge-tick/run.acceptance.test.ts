import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initPool, resetPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import {
  useMirrorOwner,
  useRunStarts,
  type RunView,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { PgRunStartStore } from "@re-cinq/lore-shared/floor/run-starts-pg.js";
import { runAutoMergeTick } from "./run.js";

const REPO = "acme/widgets";
const NOW_ISO = "2026-11-30T12:00:00.000Z";
const ENV_KEYS = [
  "FLOOR_API_URL",
  "FLOOR_SERVICE_TOKEN",
  "GITHUB_TOKEN",
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_INSTALLATION_ID",
  "LORE_DB_HOST",
  "LORE_DB_PORT",
  "LORE_DB_NAME",
  "LORE_DB_USER",
] as const;
const SAVED_ENV = new Map<string, string | undefined>();

interface PullSeed {
  number: number;
  headSha: string;
}

interface FloorPage {
  items: RunView[];
  nextCursor: string | null;
}

interface TickRecording {
  runListQueries: Array<{ limit: string | null; cursor: string | null }>;
  startedPrUrls: string[];
}

describe("runAutoMergeTick pagination beyond 100 runs", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useRunStarts(null);
    useMirrorOwner(null);
    resetPool();
    restoreEnv();
  });

  it("skips an open run and a settled current-head run on page 2 past the newest 100 runs, and starts only the unworked approved pull request", async () => {
    arrangeTickEnv();
    const pageOneRuns = Array.from({ length: 100 }, (_, index) =>
      settledRun(
        `run-page1-${index + 1}`,
        index + 1,
        `sha-${index + 1}`,
        "2026-11-30T03:00:00.000Z",
      ),
    );
    const pages: Record<string, FloorPage> = {
      "": { items: pageOneRuns, nextCursor: "page-2" },
      "page-2": {
        items: [
          openRun("run-page2-open-101", 101, "sha-101"),
          settledRun(
            "run-page2-settled-102",
            102,
            "sha-102",
            "2026-11-30T02:00:00.000Z",
          ),
        ],
        nextCursor: null,
      },
    };
    const recording = stubTickFetch({
      pulls: [
        { number: 101, headSha: "sha-101" },
        { number: 102, headSha: "sha-102" },
        { number: 103, headSha: "sha-103" },
      ],
      pages,
    });

    const summary = await runAutoMergeTick();

    expect({
      summary,
      startedPrUrls: recording.startedPrUrls,
      runListQueries: recording.runListQueries,
    }).toEqual({
      summary: "auto-merge-tick: 1 repo(s), started 1 run(s)",
      startedPrUrls: [`https://github.com/${REPO}/pull/103`],
      runListQueries: [
        { limit: "100", cursor: null },
        { limit: "100", cursor: "page-2" },
      ],
    });
  });

  it("enumerates all auto-merge runs past the 100-page cap (page 101) without truncating", async () => {
    arrangeTickEnv();
    const pages: Record<string, FloorPage> = {};

    for (let page = 1; page <= 100; page++) {
      const key = page === 1 ? "" : `page-${page}`;

      pages[key] = {
        items: [
          settledRun(
            `run-cap-${page}`,
            2000 + page,
            `sha-cap-${page}`,
            "2026-11-30T02:00:00.000Z",
          ),
        ],
        nextCursor: `page-${page + 1}`,
      };
    }
    pages["page-101"] = {
      items: [openRun("run-page101-open-201", 201, "sha-201")],
      nextCursor: null,
    };
    const recording = stubTickFetch({
      pulls: [{ number: 201, headSha: "sha-201" }],
      pages,
    });

    const summary = await runAutoMergeTick();

    expect({
      summary,
      startedPrUrls: recording.startedPrUrls,
      pagesRead: recording.runListQueries.length,
      lastCursor: recording.runListQueries.at(-1)?.cursor,
    }).toEqual({
      summary: "auto-merge-tick: 1 repo(s), started 0 run(s)",
      startedPrUrls: [],
      pagesRead: 101,
      lastCursor: "page-101",
    });
  });
});

function arrangeTickEnv(): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW_ISO));
  configureEnv();
  const pool = initPool();

  useMirrorOwner(async () => null);
  useRunStarts(new PgRunStartStore(pool));
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation(((
    sqlOrConfig: unknown,
    params?: unknown[],
  ) => answerPoolQuery(normalizeQuery(sqlOrConfig, params))) as never);
}

function configureEnv(): void {
  for (const key of ENV_KEYS) {
    if (!SAVED_ENV.has(key)) {
      SAVED_ENV.set(key, process.env[key]);
    }
  }
  process.env.FLOOR_API_URL = "http://floor.test";
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.GITHUB_TOKEN = "ghp_test_token";
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_APP_PRIVATE_KEY;
  delete process.env.GITHUB_APP_INSTALLATION_ID;
  process.env.LORE_DB_HOST = "auto-merge-tick-run.invalid";
  process.env.LORE_DB_PORT = "5432";
  process.env.LORE_DB_NAME = "lore";
  process.env.LORE_DB_USER = "lore";
}

function restoreEnv(): void {
  for (const [key, saved] of SAVED_ENV) {
    if (saved === undefined) {
      delete process.env[key];
      continue;
    }
    process.env[key] = saved;
  }
  SAVED_ENV.clear();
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

function answerPoolQuery(query: { text: string; params: unknown[] }) {
  if (
    query.text.includes("FROM lore.repos") &&
    query.text.includes("onboarding_pr_merged = true")
  ) {
    return {
      rows: [{ full_name: REPO, settings: { auto_merge: { enabled: true } } }],
      rowCount: 1,
    };
  }

  if (query.text.includes("SELECT github_id FROM lore.repos")) {
    return String(query.params[0] ?? "") === REPO
      ? { rows: [{ github_id: "2001" }], rowCount: 1 }
      : { rows: [], rowCount: 0 };
  }

  return { rows: [], rowCount: 0 };
}

function stubTickFetch(opts: {
  pulls: PullSeed[];
  pages: Record<string, FloorPage>;
}): TickRecording {
  const recording: TickRecording = {
    runListQueries: [],
    startedPrUrls: [],
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = requestUrl(input);
      const method = requestMethod(input, init);

      if (url.hostname === "floor.test") {
        return answerFloorFetch(
          { url, method, body: bodyText(init) },
          { pages: opts.pages, recording },
        );
      }

      return answerGithubFetch(url, method, opts.pulls);
    }),
  );

  return recording;
}

function requestMethod(
  input: string | URL | Request,
  init?: RequestInit,
): string {
  const raw = init?.method ?? (input instanceof Request ? input.method : "GET");

  return raw.toUpperCase();
}

function answerFloorFetch(
  request: { url: URL; method: string; body: string | null },
  floor: { pages: Record<string, FloorPage>; recording: TickRecording },
): Response {
  if (isLoopRunsQuery(request.url, request.method)) {
    return answerFloorRunsList(request.url, floor.pages, floor.recording);
  }

  if (request.method === "GET" && request.url.pathname === "/station-runs") {
    return jsonResponse(200, {
      items: [{ iteration: 1, report: { outcome: "success" } }],
    });
  }

  if (
    request.method === "POST" &&
    request.url.pathname === "/assembly-lines/auto-merge/start"
  ) {
    return answerFloorLineStart(request.body, floor.recording);
  }

  return jsonResponse(404, { title: "Not Found", status: 404 });
}

function isLoopRunsQuery(url: URL, method: string): boolean {
  if (method !== "GET" || url.pathname !== "/assembly-runs") {
    return false;
  }

  return (
    url.searchParams.get("repo") === `github.com/${REPO}` &&
    url.searchParams.get("line") === "auto-merge"
  );
}

function answerFloorRunsList(
  url: URL,
  pages: Record<string, FloorPage>,
  recording: TickRecording,
): Response {
  const cursor = url.searchParams.get("cursor");

  recording.runListQueries.push({
    limit: url.searchParams.get("limit"),
    cursor,
  });
  const page = pages[cursor ?? ""];

  return page
    ? jsonResponse(200, page)
    : jsonResponse(404, { title: "Missing page", status: 404 });
}

function answerFloorLineStart(
  body: string | null,
  recording: TickRecording,
): Response {
  const parsed = JSON.parse(body ?? "{}") as {
    startItems?: { pr_url?: { ref?: string } };
  };
  const prUrl = parsed.startItems?.pr_url?.ref ?? "";

  recording.startedPrUrls.push(prUrl);

  return jsonResponse(200, {
    run: {
      id: `run-started-${recording.startedPrUrls.length}`,
      lineId: "auto-merge",
      lineHash: "h1",
      repo: `github.com/${REPO}`,
      subjectKey: `merge_pr_url:${prUrl}`,
      startItems: {},
      outcome: null,
      reason: null,
      createdAt: NOW_ISO,
      finishedAt: null,
    },
    joined: false,
  });
}

function answerGithubFetch(
  url: URL,
  method: string,
  pulls: PullSeed[],
): Response {
  if (method !== "GET") {
    return jsonResponse(404, { message: `${method} ${url.pathname}` });
  }

  if (url.pathname === `/repos/${REPO}/pulls`) {
    return jsonResponse(
      200,
      pulls.map((seed) => ({
        number: seed.number,
        title: `Change ${seed.number}`,
        state: "open",
        draft: false,
        html_url: `https://github.com/${REPO}/pull/${seed.number}`,
        head: {
          ref: `branch-${seed.number}`,
          sha: seed.headSha,
          repo: { full_name: REPO },
        },
        base: { ref: "main" },
        user: { login: "alice", id: 10 },
        labels: [],
      })),
    );
  }

  if (
    new RegExp(`^/repos/${REPO}/commits/([^/]+)/check-runs$`).test(url.pathname)
  ) {
    return jsonResponse(
      200,
      {
        total_count: 1,
        check_runs: [
          {
            id: 1,
            app: { slug: "lore-reviewer" },
            name: "lore/code-review",
            status: "completed",
            conclusion: "success",
            output: { title: null, summary: null },
          },
        ],
      },
      url.toString(),
    );
  }

  if (
    new RegExp(`^/repos/${REPO}/commits/([^/]+)/status$`).test(url.pathname)
  ) {
    return jsonResponse(200, { statuses: [] });
  }

  return jsonResponse(404, { message: `${method} ${url.pathname}` });
}

function openRun(id: string, prNumber: number, headSha: string): RunView {
  return runView(id, prNumber, headSha, null);
}

function settledRun(
  id: string,
  prNumber: number,
  headSha: string,
  finishedAt: string,
): RunView {
  return runView(id, prNumber, headSha, finishedAt);
}

function runView(
  id: string,
  prNumber: number,
  headSha: string,
  finishedAt: string | null,
): RunView {
  const prUrl = `https://github.com/${REPO}/pull/${prNumber}`;

  return {
    id,
    lineId: "auto-merge",
    lineHash: "h1",
    repo: `github.com/${REPO}`,
    subjectKey: `merge_pr_url:${prUrl}`,
    startItems: {
      pr_url: { kind: "value", ref: prUrl, by: "lore" },
      merge_pr_url: { kind: "value", ref: prUrl, by: "lore" },
      head_sha: { kind: "value", ref: headSha, by: "lore" },
    },
    outcome: finishedAt === null ? null : "success",
    reason: null,
    createdAt: "2026-11-30T01:00:00.000Z",
    finishedAt,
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

function bodyText(init?: RequestInit): string | null {
  return typeof init?.body === "string" ? init.body : null;
}

function jsonResponse(status: number, body: unknown, url?: string): Response {
  const response = new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

  if (url) {
    Object.defineProperty(response, "url", { value: url });
  }

  return response;
}
