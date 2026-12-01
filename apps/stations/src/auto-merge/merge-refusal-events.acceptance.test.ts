import { generateKeyPairSync } from "node:crypto";
import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startAutoMergeStations } from "./station.js";

const FLOOR_URL = "http://floor.test";
const LORE_APP_ID = "100";
const LORE_KEY = newPemKey();
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const REPO = "re-cinq/app";

type FailStep = "enableAutoMerge" | "approve" | "merge" | "none";

interface Scenario {
  requiredApprovals: number;
  failStep: FailStep;
  failureMessage: string;
}

interface EmittedRefusal {
  eventName: string;
  params: Record<string, unknown>;
}

interface ScenarioOutcome {
  outcome: unknown;
  refusals: EmittedRefusal[];
}

describe("auto-merge refusal event emission", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it("emits lore.pull_request.merge_refused with repo, pr_number, and message when GitHub refuses enableAutoMerge, approve, or merge", async () => {
    const outcomes = [
      await runScenario({
        requiredApprovals: 1,
        failStep: "enableAutoMerge",
        failureMessage: "Pull request is not mergeable",
      }),
      await runScenario({
        requiredApprovals: 1,
        failStep: "approve",
        failureMessage: "Can not approve your own pull request",
      }),
      await runScenario({
        requiredApprovals: 0,
        failStep: "merge",
        failureMessage: "Base branch was modified",
      }),
    ];

    expect(outcomes).toEqual([
      refusedOutcome("Pull request is not mergeable"),
      refusedOutcome("Can not approve your own pull request"),
      refusedOutcome("Base branch was modified"),
    ]);
  }, 60_000);

  it("emits no lore.pull_request.merge_refused event when approval and arming succeed", async () => {
    const result = await runScenario({
      requiredApprovals: 1,
      failStep: "none",
      failureMessage: "",
    });

    expect(result).toEqual({ outcome: "success", refusals: [] });
  }, 60_000);
});

function refusedOutcome(message: string) {
  return {
    outcome: "failed",
    refusals: [
      {
        eventName: "lore.pull_request.merge_refused",
        params: {
          repo: REPO,
          pr_number: 7,
          message: expect.stringContaining(message),
        },
      },
    ],
  };
}

async function runScenario(scenario: Scenario): Promise<ScenarioOutcome> {
  vi.resetModules();
  configureBaseEnv();

  const poolModule = await import("@re-cinq/lore-shared/db/pg-pool.js");

  poolModule.initPool();

  return executeScenario(scenario, poolModule.resetPool);
}

async function executeScenario(
  scenario: Scenario,
  resetPool: () => void,
): Promise<ScenarioOutcome> {
  const refusals: EmittedRefusal[] = [];

  stubDb(refusals);

  const { eventProxy } = await import("../outbound/queues.js");

  await eventProxy().start();

  const { reportPromise, resolveReport } = deferredReport();

  globalThis.fetch = createStationFetch(scenario, resolveReport);

  const { startAutoMergeStations: startStations } =
    await import("./station.js");
  const stations = startStations();

  return finishScenario({
    reportPromise,
    stations,
    stopProxy: () => eventProxy().stop(5000),
    resetPool,
    refusals,
  });
}

async function finishScenario(ctx: {
  reportPromise: Promise<Record<string, unknown>>;
  stations: ReturnType<typeof startAutoMergeStations>;
  stopProxy: () => Promise<number>;
  resetPool: () => void;
  refusals: EmittedRefusal[];
}): Promise<ScenarioOutcome> {
  try {
    const report = await ctx.reportPromise;

    await Promise.all(ctx.stations.map((station) => station.stop()));
    await ctx.stopProxy();

    return { outcome: report.outcome, refusals: ctx.refusals };
  } finally {
    await Promise.all(ctx.stations.map((station) => station.stop()));
    await ctx.stopProxy();
    ctx.resetPool();
  }
}

function deferredReport() {
  let resolveReport: (report: Record<string, unknown>) => void = () => {};
  const reportPromise = new Promise<Record<string, unknown>>((resolve) => {
    resolveReport = resolve;
  });

  return { reportPromise, resolveReport };
}

function stubDb(refusals: EmittedRefusal[]): void {
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation(((
    sql: unknown,
    params?: unknown[],
  ) => {
    const text = String(sql);

    if (text.includes("INSERT INTO pipeline.events")) {
      captureRefusalEvent(params, refusals);
    }

    return Promise.resolve(dbAnswer(text));
  }) as never);
}

function captureRefusalEvent(
  params: unknown[] | undefined,
  refusals: EmittedRefusal[],
): void {
  const eventName = String(params?.[0] ?? "");

  if (eventName !== "lore.pull_request.merge_refused") {
    return;
  }

  refusals.push({
    eventName,
    params: JSON.parse(String(params?.[2] ?? "{}")) as Record<string, unknown>,
  });
}

function dbAnswer(sql: string): { rows: unknown[]; rowCount: number } {
  if (sql.includes("lore.github_installations")) {
    return { rows: [installationRow()], rowCount: 1 };
  }

  if (sql.includes("FROM lore.repos")) {
    return {
      rows: [{ settings: { auto_merge: { enabled: true } } }],
      rowCount: 1,
    };
  }

  return { rows: [], rowCount: 0 };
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
  scenario: Scenario,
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
    const response = routeRequest(url, req.method, scenario, {
      onReport,
      takeClaim,
      bodyText: req.bodyText,
    });

    Object.defineProperty(response, "url", { value: req.url });

    return response;
  };
}

function routeRequest(
  url: URL,
  method: string,
  scenario: Scenario,
  ctx: {
    onReport: (report: Record<string, unknown>) => void;
    takeClaim: () => boolean;
    bodyText: string;
  },
): Response {
  if (url.hostname === "floor.test") {
    return handleFloor(url.pathname, ctx.bodyText, ctx.onReport, ctx.takeClaim);
  }

  if (url.hostname === "api.github.com") {
    return handleGithub(url.pathname, method, scenario);
  }

  return new Response("not found", { status: 404 });
}

function handleFloor(
  pathname: string,
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
  takeClaim: () => boolean,
): Response {
  const visitId = "visit-automerge-7";

  if (pathname === "/events/claim") {
    return jsonResponse(
      takeClaim()
        ? [{ id: "evt-7", name: "station_run.dispatch", payload: { visitId } }]
        : [],
    );
  }

  if (pathname === `/station-runs/${visitId}/brief`) {
    return briefResponse(visitId);
  }

  return handleFloorEvents(pathname, bodyText, onReport);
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
    return acceptEventReport(bodyText, onReport);
  }

  if (pathname === "/events/evt-7/fail") {
    return recordFailedVisit(bodyText, onReport);
  }

  return new Response("not found", { status: 404 });
}

function acceptEventReport(
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  const parsed = JSON.parse(bodyText) as {
    payload?: { report?: Record<string, unknown> };
  };

  onReport(parsed.payload?.report ?? {});

  return jsonResponse({ ok: true }, 201);
}

function recordFailedVisit(
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  const parsed = JSON.parse(bodyText) as { error?: string };

  onReport({ outcome: "station_failed", error: parsed.error ?? "unknown" });

  return new Response(null, { status: 404 });
}

function handleGithub(
  pathname: string,
  method: string,
  scenario: Scenario,
): Response {
  if (method === "GET") {
    return handleGithubGet(pathname, scenario.requiredApprovals);
  }

  return handleGithubWrite(pathname, scenario);
}

function handleGithubGet(
  pathname: string,
  requiredApprovals: number,
): Response {
  if (pathname === "/app") {
    return jsonResponse({ slug: "lore-agent" });
  }

  const canned = staticRepoGet(pathname, requiredApprovals);

  if (canned) {
    return canned;
  }

  return pathname.includes("/contents/")
    ? jsonResponse({ message: "Not Found" }, 404)
    : jsonResponse([]);
}

function staticRepoGet(
  pathname: string,
  requiredApprovals: number,
): Response | undefined {
  const routes = new Map<string, () => Response>([
    [
      `/repos/${REPO}`,
      () => jsonResponse({ default_branch: "main", full_name: REPO }),
    ],
    [`/repos/${REPO}/pulls/7`, () => pullJson()],
    [
      `/repos/${REPO}/compare/main...lore%2Ffeat`,
      () => jsonResponse({ status: "identical", behind_by: 0, ahead_by: 1 }),
    ],
    [
      `/repos/${REPO}/rules/branches/main`,
      () => rulesetJson(requiredApprovals),
    ],
    [
      `/repos/${REPO}/branches/main/protection`,
      () => jsonResponse({ message: "Branch not protected" }, 404),
    ],
  ]);

  return routes.get(pathname)?.();
}

function rulesetJson(requiredApprovals: number): Response {
  return jsonResponse(
    requiredApprovals > 0
      ? [
          {
            type: "pull_request",
            parameters: { required_approving_review_count: requiredApprovals },
          },
        ]
      : [],
  );
}

function pullJson(): Response {
  return jsonResponse({
    number: 7,
    node_id: "PR_node_7",
    title: "PR 7",
    state: "open",
    draft: false,
    html_url: `https://github.com/${REPO}/pull/7`,
    head: { ref: "lore/feat", sha: "sha-head-7" },
    base: { ref: "main" },
    user: { id: 1, login: "alice" },
    auto_merge: null,
    body: "",
  });
}

function handleGithubWrite(pathname: string, scenario: Scenario): Response {
  if (/^\/app\/installations\/\d+\/access_tokens$/.test(pathname)) {
    return jsonResponse(
      { token: "ghs_inst_1001", expires_at: "2099-01-01T00:00:00Z" },
      201,
    );
  }

  if (pathname === "/graphql") {
    return handleGraphqlWrite(scenario);
  }

  if (pathname === `/repos/${REPO}/pulls/7/reviews`) {
    return handleReviewWrite(scenario);
  }

  if (pathname === `/repos/${REPO}/pulls/7/merge`) {
    return handleMergeWrite(scenario);
  }

  return jsonResponse({ id: 1 }, 201);
}

function handleGraphqlWrite(scenario: Scenario): Response {
  if (scenario.failStep === "enableAutoMerge") {
    return jsonResponse({ errors: [{ message: scenario.failureMessage }] });
  }

  return jsonResponse({
    data: { enablePullRequestAutoMerge: { pullRequest: { id: "PR_node_7" } } },
  });
}

function handleReviewWrite(scenario: Scenario): Response {
  if (scenario.failStep === "approve") {
    return jsonResponse({ message: scenario.failureMessage }, 422);
  }

  return jsonResponse({ id: 1 }, 200);
}

function handleMergeWrite(scenario: Scenario): Response {
  if (scenario.failStep === "merge") {
    return jsonResponse({ message: scenario.failureMessage }, 405);
  }

  return jsonResponse({ merged: true }, 200);
}

function newPemKey(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

  return privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

function configureBaseEnv(): void {
  delete process.env.GITHUB_TOKEN;
  delete process.env.GITHUB_APP_INSTALLATION_ID;
  delete process.env.LORE_REVIEWER_APP_INSTALLATION_ID;
  process.env.GITHUB_ORG = "re-cinq";
  process.env.GITHUB_APP_ID = LORE_APP_ID;
  process.env.GITHUB_APP_PRIVATE_KEY = LORE_KEY;
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.LORE_DB_HOST = "auto-merge-refusal-db.invalid";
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
