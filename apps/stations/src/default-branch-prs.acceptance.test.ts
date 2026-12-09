import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { initPool, resetPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { startOpenSpecPrStation } from "./planning/open-spec-pr/station.js";
import { startOpenLoopPrStation } from "./implementation-loop/open-pr/station.js";
import { startOpenOnboardPrStation } from "./onboard/open-pr/station.js";
import { startOpenUpkeepPrStation } from "./spec-upkeep/open-pr/station.js";

const FLOOR_URL = "http://floor.test";
const REPO = "acme/develop-repo";
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

interface StationRunConfig {
  needs: Record<string, unknown>[];
  blobs: Record<string, string>;
  sentBases: string[];
  claimEvents: () => unknown[];
  onReport: (report: Record<string, unknown>) => void;
}

const SCHEDULE_START = {
  start_kind: "schedule",
  actor_github_id: null,
  github_repo_id: "101",
};

function rowsFor(sql: string): unknown[] {
  if (sql.includes("FROM lore.run_starts")) {
    return [SCHEDULE_START];
  }

  return sql.includes("SET onboarding_pr_url") ? [{ id: "repo-1" }] : [];
}

describe("pull requests opened on a repository whose default branch is develop", () => {
  beforeEach(() => {
    configureEnv();
    initPool();
    vi.spyOn(pg.Pool.prototype, "query").mockImplementation(((sql: string) =>
      Promise.resolve({
        rows: rowsFor(sql),
        rowCount: 1,
      })) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetPool();
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it("open-spec-pr opens against develop rather than main", async () => {
    const { report, sentBases } = await runStation(
      startOpenSpecPrStation,
      [
        {
          name: "target",
          kind: "git",
          repoUrl: `https://github.com/${REPO}`,
          ref: "lore/feature-planning/plan-1",
        },
        {
          name: "plan_title",
          kind: "value",
          value: "Target default branch",
        },
        {
          name: "spec_plan",
          kind: "file",
          url: `${FLOOR_URL}/blobs/spec-plan`,
        },
      ],
      {
        "/blobs/spec-plan": JSON.stringify({
          creates: ["specs/widget/spec.md"],
        }),
      },
    );

    expect({ outcome: report.outcome, sentBases }).toEqual({
      outcome: "success",
      sentBases: ["develop"],
    });
  }, 60_000);

  it("loop-open-pr opens its draft pull request against develop rather than main", async () => {
    const { report, sentBases } = await runStation(startOpenLoopPrStation, [
      {
        name: "target",
        kind: "git",
        repoUrl: `https://github.com/${REPO}`,
        ref: "lore/implementation-loop/issue-77",
      },
      { name: "task_id", kind: "value", value: "task-loop-1" },
      { name: "issue_title", kind: "value", value: "Fix default branch" },
      { name: "issue_number", kind: "value", value: "77" },
    ]);

    expect({ outcome: report.outcome, sentBases }).toEqual({
      outcome: "success",
      sentBases: ["develop"],
    });
  }, 60_000);

  it("onboard-open-pr opens the onboarding pull request against develop rather than main", async () => {
    const { report, sentBases } = await runStation(startOpenOnboardPrStation, [
      {
        name: "target",
        kind: "git",
        repoUrl: `https://github.com/${REPO}`,
        ref: "lore/onboard/task-2",
      },
      { name: "task_id", kind: "value", value: "task-2" },
      { name: "enrol_summary", kind: "value", value: "Configured CI" },
      { name: "ingest_report", kind: "value", value: "Ingested 3 files" },
    ]);

    expect({ outcome: report.outcome, sentBases }).toEqual({
      outcome: "success",
      sentBases: ["develop"],
    });
  }, 60_000);

  it("spec-upkeep-open-pr opens the upkeep pull request against develop rather than main", async () => {
    const { report, sentBases } = await runStation(startOpenUpkeepPrStation, [
      {
        name: "target",
        kind: "git",
        repoUrl: `https://github.com/${REPO}`,
        ref: "lore/spec-upkeep/2026-11-27",
      },
    ]);

    expect({ outcome: report.outcome, sentBases }).toEqual({
      outcome: "success",
      sentBases: ["develop"],
    });
  }, 60_000);
});

function configureEnv(): void {
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_APP_PRIVATE_KEY;
  delete process.env.GITHUB_APP_INSTALLATION_ID;
  process.env.GITHUB_TOKEN = "ghs_default_branch_test";
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.LORE_DB_HOST = "default-branch-test.invalid";
  process.env.LORE_DB_PORT = "5432";
  process.env.LORE_DB_NAME = "lore";
  process.env.LORE_DB_USER = "lore";
}

async function runStation(
  start: () => { stop: () => Promise<void> },
  needs: Record<string, unknown>[],
  blobs: Record<string, string> = {},
): Promise<{
  report: Record<string, unknown>;
  sentBases: string[];
}> {
  let resolveReport: (report: Record<string, unknown>) => void = () => {};
  const reportPromise = new Promise<Record<string, unknown>>((resolve) => {
    resolveReport = resolve;
  });
  const sentBases: string[] = [];
  let claimed = false;

  globalThis.fetch = createFetch({
    needs,
    blobs,
    sentBases,
    claimEvents: () => {
      if (claimed) {
        return [];
      }
      claimed = true;

      return [
        {
          id: "evt-1",
          name: "station_run.dispatch",
          payload: { visitId: "visit-1" },
        },
      ];
    },
    onReport: resolveReport,
  });
  const station = start();

  try {
    const report = await reportPromise;

    return { report, sentBases };
  } finally {
    await station.stop();
  }
}

function createFetch(config: StationRunConfig): typeof fetch {
  return async (input, init) => {
    const request = await resolveRequest(input, init);
    const url = new URL(request.url);

    if (url.hostname === "floor.test") {
      return handleFloor(url, request.bodyText, config);
    }

    if (url.hostname === "api.github.com") {
      return handleGithub(
        url,
        request.method,
        request.bodyText,
        config.sentBases,
      );
    }

    return new Response("not found", { status: 404 });
  };
}

async function resolveRequest(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Promise<{ method: string; url: string; bodyText: string }> {
  if (input instanceof Request) {
    return resolveRequestObject(input, init);
  }

  return {
    method: requestMethod(init, "GET"),
    url: input.toString(),
    bodyText: initBodyText(init),
  };
}

async function resolveRequestObject(
  input: Request,
  init: RequestInit | undefined,
): Promise<{ method: string; url: string; bodyText: string }> {
  return {
    method: requestMethod(init, input.method),
    url: input.url,
    bodyText: await input.clone().text(),
  };
}

function requestMethod(
  init: RequestInit | undefined,
  fallback: string,
): string {
  return (init?.method ?? fallback).toUpperCase();
}

function initBodyText(init: RequestInit | undefined): string {
  return typeof init?.body === "string" ? init.body : "";
}

function handleFloor(
  url: URL,
  bodyText: string,
  config: StationRunConfig,
): Response {
  if (url.pathname === "/events/claim") {
    return jsonResponse(config.claimEvents());
  }

  if (url.pathname === "/station-runs/visit-1/brief") {
    return jsonResponse({
      visitId: "visit-1",
      iteration: 1,
      deadlineMinutes: 10,
      token: "visit-token",
      needs: config.needs,
    });
  }

  if (url.pathname in config.blobs) {
    return new Response(config.blobs[url.pathname], { status: 200 });
  }

  return handleFloorEvent(url.pathname, bodyText, config.onReport);
}

function handleFloorEvent(
  pathname: string,
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  if (pathname === "/events/evt-1/ack") {
    return new Response(null, { status: 204 });
  }

  if (pathname === "/events") {
    return reportAccepted(bodyText, onReport);
  }

  if (pathname === "/events/evt-1/fail") {
    return reportFailed(bodyText, onReport);
  }

  return new Response("not found", { status: 404 });
}

function reportAccepted(
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  const parsed = JSON.parse(bodyText) as {
    payload?: { report?: Record<string, unknown> };
  };
  const payload = parsed.payload;

  onReport(payload ? (payload.report ?? {}) : {});

  return jsonResponse({ ok: true }, 201);
}

function reportFailed(
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  const parsed = JSON.parse(bodyText) as { error?: string };

  onReport({
    outcome: "station_failed",
    error: parsed.error ?? "unknown",
  });

  return new Response(null, { status: 204 });
}

function handleGithub(
  url: URL,
  method: string,
  bodyText: string,
  sentBases: string[],
): Response {
  if (method === "GET") {
    return githubGet(url.pathname);
  }

  if (method === "POST") {
    return githubPost(url.pathname, bodyText, sentBases);
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

function githubGet(pathname: string): Response {
  if (pathname === `/repos/${REPO}`) {
    return jsonResponse({
      id: 101,
      full_name: REPO,
      name: "develop-repo",
      owner: { login: "acme" },
      default_branch: "develop",
    });
  }

  if (pathname === `/repos/${REPO}/pulls`) {
    return jsonResponse([]);
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

function githubPost(
  pathname: string,
  bodyText: string,
  sentBases: string[],
): Response {
  if (pathname === `/repos/${REPO}/pulls`) {
    return createPullResponse(bodyText, sentBases);
  }

  if (pathname === `/repos/${REPO}/issues/42/labels`) {
    return jsonResponse([]);
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

function createPullResponse(bodyText: string, sentBases: string[]): Response {
  const body = JSON.parse(bodyText) as {
    title: string;
    body?: string;
    head: string;
    base: string;
    draft?: boolean;
  };

  sentBases.push(body.base);

  if (body.base !== "develop") {
    return jsonResponse(
      {
        message: "Validation Failed",
        errors: [{ resource: "PullRequest", field: "base", code: "invalid" }],
      },
      422,
    );
  }

  return jsonResponse(
    {
      id: 4201,
      node_id: "PR_kwDO_42",
      number: 42,
      title: body.title,
      body: body.body ?? "",
      html_url: `https://github.com/${REPO}/pull/42`,
      state: "open",
      draft: Boolean(body.draft),
      head: { ref: body.head, sha: "head-sha" },
      base: { ref: body.base },
      labels: [],
      user: { login: "lore-bot" },
    },
    201,
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
