import { generateKeyPairSync } from "node:crypto";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startAutoMergeStations } from "./station.js";

const FLOOR_URL = "http://floor.test";
const LORE_APP_ID = "100";
const LORE_KEY = newPemKey();
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const REPO = "re-cinq/app";

interface ApproveActions {
  reviews: string[];
  merges: string[];
  armed: string[];
}

let resetPoolFn: (() => void) | undefined;

describe("auto-merge approve station on behind-main pull requests", () => {
  beforeEach(() => {
    vi.resetModules();
    configureEnv();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetPoolFn?.();
    resetPoolFn = undefined;
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it("does not approve or merge a pull request whose head is behind main on the strength of its existing green checks", async () => {
    const verdict = await runApproveStation();

    expect(verdict).toEqual({
      outcome: "failed",
      reviews: [],
      merges: [],
      armed: [],
    });
  }, 60_000);
});

async function runApproveStation() {
  const poolModule = await import("@re-cinq/lore-shared/db/pg-pool.js");

  poolModule.initPool();
  resetPoolFn = poolModule.resetPool;

  stubDb();

  const actions: ApproveActions = { reviews: [], merges: [], armed: [] };
  let resolveReport: (report: Record<string, unknown>) => void = () => {};
  const reportPromise = new Promise<Record<string, unknown>>((resolve) => {
    resolveReport = resolve;
  });

  globalThis.fetch = createStationFetch(actions, resolveReport);

  const { startAutoMergeStations: startStations } =
    await import("./station.js");
  const stations = startStations();

  try {
    const report = await reportPromise;

    return { outcome: report.outcome, ...actions };
  } finally {
    await Promise.all(stations.map((station) => station.stop()));
  }
}

function stubDb(): void {
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation(((sql: unknown) => {
    const text = String(sql);

    if (text.includes("lore.github_installations")) {
      return Promise.resolve({ rows: [installationRow()], rowCount: 1 });
    }

    if (text.includes("FROM lore.repos")) {
      return Promise.resolve({
        rows: [{ settings: { auto_merge: { enabled: true } } }],
        rowCount: 1,
      });
    }

    return Promise.resolve({ rows: [], rowCount: 0 });
  }) as never);
}

function installationRow() {
  const at = new Date("2026-09-10T20:00:00.000Z");

  return {
    installation_id: "1001",
    account_login: "re-cinq",
    account_type: "Organization",
    repository_selection: "all",
    suspended_at: null,
    installed_at: at,
    updated_at: at,
  };
}

function createStationFetch(
  actions: ApproveActions,
  onReport: (report: Record<string, unknown>) => void,
): typeof fetch {
  let claimed = false;
  const takeClaim = () => {
    const hit = !claimed;

    claimed = true;

    return hit;
  };

  return async (input, init) => {
    const req = await resolveRequest(input, init);
    const url = new URL(req.url);
    const response = routeStationRequest(url, req, {
      actions,
      onReport,
      takeClaim,
    });

    Object.defineProperty(response, "url", { value: req.url });

    return response;
  };
}

interface StationContext {
  actions: ApproveActions;
  onReport: (report: Record<string, unknown>) => void;
  takeClaim: () => boolean;
}

function routeStationRequest(
  url: URL,
  req: { method: string; bodyText: string },
  ctx: StationContext,
): Response {
  if (url.hostname === "floor.test") {
    return handleFloor(url, req.bodyText, ctx.onReport, ctx.takeClaim);
  }

  if (url.hostname === "api.github.com") {
    return handleGithub(url.pathname, req, ctx.actions);
  }

  return new Response("not found", { status: 404 });
}

function handleFloor(
  url: URL,
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
  takeClaim: () => boolean,
): Response {
  const visitId = "visit-automerge-7";

  if (url.pathname === "/events/claim") {
    return jsonResponse(
      takeClaim()
        ? [{ id: "evt-7", name: "station_run.dispatch", payload: { visitId } }]
        : [],
    );
  }

  if (url.pathname === `/station-runs/${visitId}/brief`) {
    return briefResponse(visitId);
  }

  return handleFloorEvents(url.pathname, bodyText, onReport);
}

function briefResponse(visitId: string): Response {
  return jsonResponse({
    visitId,
    iteration: 1,
    deadlineMinutes: 10,
    token: "visit-token",
    needs: [
      {
        name: "pr_url",
        kind: "value",
        value: `https://github.com/${REPO}/pull/7`,
      },
    ],
  });
}

function handleFloorEvents(
  pathname: string,
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  if (pathname === "/events/evt-7/ack") {
    return new Response(null, { status: 204 });
  }

  if (pathname === "/events") {
    const parsed = JSON.parse(bodyText) as {
      payload?: { report?: Record<string, unknown> };
    };

    onReport(parsed.payload?.report ?? {});

    return jsonResponse({ ok: true }, 201);
  }

  return new Response("not found", { status: 404 });
}

function handleGithub(
  pathname: string,
  req: { method: string; bodyText: string },
  actions: ApproveActions,
): Response {
  if (req.method === "GET") {
    return handleGithubGet(pathname);
  }

  return handleGithubWrite(pathname, req.bodyText, actions);
}

function handleGithubGet(pathname: string): Response {
  if (pathname === "/app") {
    return jsonResponse({ slug: "lore-agent" });
  }

  if (pathname === `/repos/${REPO}`) {
    return jsonResponse({ full_name: REPO, default_branch: "main" });
  }

  if (pathname === `/repos/${REPO}/pulls/7`) {
    return pullResponse();
  }

  if (pathname.startsWith(`/repos/${REPO}/compare/`)) {
    return jsonResponse({ status: "behind", behind_by: 3 });
  }

  return handleCheckGet(pathname);
}

function handleCheckGet(pathname: string): Response {
  if (pathname.endsWith("/check-runs")) {
    return checkRunsResponse();
  }

  if (pathname.endsWith("/status")) {
    return jsonResponse({ state: "success", statuses: [] });
  }

  if (pathname === `/repos/${REPO}/branches/main/protection`) {
    return jsonResponse({ message: "Branch not protected" }, 404);
  }

  return jsonResponse([]);
}

function pullResponse(): Response {
  return jsonResponse({
    number: 7,
    node_id: "PR_node_7",
    title: "PR 7",
    state: "open",
    draft: false,
    mergeable: true,
    mergeable_state: "clean",
    html_url: `https://github.com/${REPO}/pull/7`,
    head: {
      ref: "feat/old",
      sha: "sha-old",
      repo: { full_name: REPO },
    },
    base: { ref: "main" },
    created_at: "2026-10-01T00:00:00Z",
    user: { id: 1, login: "alice" },
    auto_merge: null,
    body: "",
  });
}

function checkRunsResponse(): Response {
  return jsonResponse({
    total_count: 2,
    check_runs: [
      {
        id: 1,
        app: { slug: "github-actions" },
        name: "build",
        status: "completed",
        conclusion: "success",
        output: { title: null, summary: null },
      },
      {
        id: 2,
        app: { slug: "lore-agent" },
        name: "lore/code-review",
        status: "completed",
        conclusion: "success",
        output: { title: null, summary: null },
      },
    ],
  });
}

function handleGithubWrite(
  pathname: string,
  bodyText: string,
  actions: ApproveActions,
): Response {
  if (/^\/app\/installations\/\d+\/access_tokens$/.test(pathname)) {
    return jsonResponse(
      { token: "ghs_inst_1001", expires_at: "2099-01-01T00:00:00Z" },
      201,
    );
  }

  if (pathname === "/graphql") {
    return handleGraphqlWrite(bodyText, actions);
  }

  if (pathname === `/repos/${REPO}/pulls/7/reviews`) {
    actions.reviews.push(bodyText);

    return jsonResponse({ id: actions.reviews.length }, 200);
  }

  if (pathname === `/repos/${REPO}/pulls/7/merge`) {
    actions.merges.push(bodyText);

    return jsonResponse({ merged: true }, 200);
  }

  return jsonResponse({ id: 1 }, 201);
}

function handleGraphqlWrite(
  bodyText: string,
  actions: ApproveActions,
): Response {
  if (bodyText.includes("enablePullRequestAutoMerge")) {
    actions.armed.push(bodyText);

    return jsonResponse({
      data: {
        enablePullRequestAutoMerge: { pullRequest: { id: "PR_node_7" } },
      },
    });
  }

  if (bodyText.includes("updatePullRequestBranch")) {
    return jsonResponse({
      data: { updatePullRequestBranch: { pullRequest: { id: "PR_node_7" } } },
    });
  }

  return jsonResponse({
    data: {
      repository: {
        pullRequest: { id: "PR_node_7", isDraft: false },
      },
    },
  });
}

function newPemKey(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

  return privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

function configureEnv(): void {
  delete process.env.GITHUB_TOKEN;
  delete process.env.GITHUB_APP_INSTALLATION_ID;
  delete process.env.LORE_REVIEWER_APP_INSTALLATION_ID;
  process.env.GITHUB_ORG = "re-cinq";
  process.env.GITHUB_APP_ID = LORE_APP_ID;
  process.env.GITHUB_APP_PRIVATE_KEY = LORE_KEY;
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.LORE_DB_HOST = "base-drift-test-db.invalid";
  process.env.LORE_DB_PORT = "5432";
  process.env.LORE_DB_NAME = "lore";
  process.env.LORE_DB_USER = "lore";
}

async function resolveRequest(
  input: string | URL | Request,
  init: RequestInit = {},
): Promise<{ method: string; url: string; bodyText: string }> {
  if (input instanceof Request) {
    return {
      method: (init.method ?? input.method).toUpperCase(),
      url: input.url,
      bodyText: await input.clone().text(),
    };
  }

  return {
    method: (init.method ?? "GET").toUpperCase(),
    url: input.toString(),
    bodyText: typeof init.body === "string" ? init.body : "",
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

void startAutoMergeStations;
