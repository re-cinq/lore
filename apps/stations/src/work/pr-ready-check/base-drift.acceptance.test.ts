import { generateKeyPairSync } from "node:crypto";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { judgeFloorPullRequest } from "./pr-ready-check.js";

const FLOOR_URL = "http://floor.test";
const LORE_APP_ID = "100";
const LORE_KEY = newPemKey();
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const REPO = "re-cinq/app";
const PR_CREATED_AT = "2026-10-01T00:00:00Z";

interface CheckRunFixture {
  id: number;
  app: { slug: string };
  name: string;
  status: string;
  conclusion: string;
  output: { title: null; summary: null };
}

interface PrState {
  number: number;
  headSha: string;
  behindBy: number;
  checksBySha: Map<string, CheckRunFixture[]>;
  refuseUpdate: boolean;
  updateMethods: string[];
}

interface RecordedOutputs {
  reports: Array<Record<string, unknown>>;
  blockedReasons: Array<{
    repo: string;
    prNumber: number;
    reason: string;
    detail: string | null;
  }>;
}

let resetPoolFn: (() => void) | undefined;

describe("auto-merge wait on behind-main pull requests", () => {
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

  it("holds a green, reviewed PR that is behind main, updates its branch by merging main into it, and resumes await-merge only once checks and Lore's review pass on the new head", async () => {
    const pr = initialPr(42, { refuseUpdate: false });
    const outputs = await bootWorld(pr);
    const { judgeFloorPullRequest: judge } =
      await import("./pr-ready-check.js");
    const stepResumed = async () => {
      await judge(REPO, 42);

      return hasSuccessReport(outputs);
    };
    const resumed = [await stepResumed()];

    pr.checksBySha.set("sha-new", [
      checkRunEntry(1, "build", "in_progress", "success"),
    ]);
    resumed.push(await stepResumed());

    pr.checksBySha.set("sha-new", [
      checkRunEntry(1, "build", "completed", "success"),
    ]);
    resumed.push(await stepResumed());

    pr.checksBySha.set("sha-new", [
      checkRunEntry(1, "build", "completed", "success"),
      checkRunEntry(2, "lore/code-review", "completed", "success"),
    ]);
    resumed.push(await stepResumed());

    expect({
      resumed,
      updateMethods: pr.updateMethods,
      headSha: pr.headSha,
    }).toEqual({
      resumed: [false, false, false, true],
      updateMethods: ["MERGE"],
      headSha: "sha-new",
    });
  }, 60_000);

  it("holds a behind-main PR that cannot be updated and records the hold reason for the auto-merge board", async () => {
    const pr = initialPr(43, { refuseUpdate: true });
    const outputs = await bootWorld(pr);
    const { judgeFloorPullRequest: judge } =
      await import("./pr-ready-check.js");

    await judge(REPO, 43);

    expect(snapshot(outputs, pr)).toEqual({
      resumed: false,
      hold: "behind main",
    });
  }, 60_000);
});

function initialPr(
  number: number,
  options: { refuseUpdate: boolean },
): PrState {
  return {
    number,
    headSha: "sha-old",
    behindBy: 3,
    refuseUpdate: options.refuseUpdate,
    updateMethods: [],
    checksBySha: new Map([
      [
        "sha-old",
        [
          checkRunEntry(1, "build", "completed", "success"),
          checkRunEntry(2, "lore/code-review", "completed", "success"),
        ],
      ],
      ["sha-new", []],
    ]),
  };
}

function hasSuccessReport(outputs: RecordedOutputs): boolean {
  return outputs.reports.some((entry) => entry.outcome === "success");
}

function checkRunEntry(
  id: number,
  name: string,
  status: string,
  conclusion: string,
) {
  return {
    id,
    app: { slug: id === 2 ? "lore-agent" : "github-actions" },
    name,
    status,
    conclusion,
    output: { title: null, summary: null },
  };
}

function snapshot(outputs: RecordedOutputs, pr: PrState) {
  const resumed = outputs.reports.some((entry) => entry.outcome === "success");

  return { resumed, hold: holdReasonOf(outputs, pr.number) };
}

function holdReasonOf(
  outputs: RecordedOutputs,
  prNumber: number,
): string | null {
  const row = outputs.blockedReasons.find(
    (entry) => entry.prNumber === prNumber,
  );

  if (row?.reason === "base_behind") {
    return `behind ${row.detail ?? "main"}`;
  }
  const failed = outputs.reports.find(
    (entry) =>
      entry.outcome === "failed" && /behind main/i.test(JSON.stringify(entry)),
  );

  return failed ? "behind main" : null;
}

async function bootWorld(pr: PrState): Promise<RecordedOutputs> {
  const poolModule = await import("@re-cinq/lore-shared/db/pg-pool.js");

  poolModule.initPool();
  resetPoolFn = poolModule.resetPool;

  const outputs: RecordedOutputs = { reports: [], blockedReasons: [] };

  stubDb(outputs);
  globalThis.fetch = createWorldFetch(pr, outputs);

  return outputs;
}

function stubDb(outputs: RecordedOutputs): void {
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation(((
    sql: unknown,
    params?: unknown[],
  ) => handleSql(String(sql), params ?? [], outputs)) as never);
}

function handleSql(
  sql: string,
  params: unknown[],
  outputs: RecordedOutputs,
): Promise<{ rows: unknown[]; rowCount: number }> {
  if (sql.includes("lore.github_installations")) {
    return Promise.resolve({ rows: [installationRow()], rowCount: 1 });
  }

  if (sql.includes("FROM lore.repos")) {
    return Promise.resolve({
      rows: [
        { settings: { auto_merge: { enabled: true, min_age_hours: 24 } } },
      ],
      rowCount: 1,
    });
  }

  if (sql.includes("SELECT reason, detail FROM pipeline.pr_blocked_reasons")) {
    const matched = outputs.blockedReasons.filter(
      (row) =>
        row.repo === String(params[0]) && row.prNumber === Number(params[1]),
    );

    return Promise.resolve({ rows: matched, rowCount: matched.length });
  }

  if (sql.includes("INSERT INTO pipeline.events")) {
    recordSqlEvent(params, outputs);
  }
  mutateBlockedReasons(sql, params, outputs);

  return Promise.resolve({ rows: [], rowCount: 0 });
}

function mutateBlockedReasons(
  sql: string,
  params: unknown[],
  outputs: RecordedOutputs,
): void {
  if (sql.includes("INSERT INTO pipeline.pr_blocked_reasons")) {
    recordSqlBlock(params, outputs);

    return;
  }

  if (
    sql.includes("DELETE FROM pipeline.pr_blocked_reasons") ||
    sql.includes("UPDATE pipeline.pr_blocked_reasons")
  ) {
    outputs.blockedReasons = outputs.blockedReasons.filter(
      (row) =>
        row.repo !== String(params[0]) || row.prNumber !== Number(params[1]),
    );
  }
}

function recordSqlEvent(params: unknown[], outputs: RecordedOutputs): void {
  if (params[0] !== "station_run.reported") {
    return;
  }
  const body = JSON.parse(String(params[2] ?? "{}")) as {
    report?: Record<string, unknown>;
  };

  if (body.report) {
    outputs.reports.push(body.report);
  }
}

function recordSqlBlock(params: unknown[], outputs: RecordedOutputs): void {
  outputs.blockedReasons.push({
    repo: String(params[0] ?? ""),
    prNumber: Number(params[1] ?? 0),
    reason: String(params[2] ?? ""),
    detail:
      params[3] === null || params[3] === undefined ? null : String(params[3]),
  });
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

function createWorldFetch(pr: PrState, outputs: RecordedOutputs): typeof fetch {
  return async (input, init) => {
    const req = await resolveRequest(input, init);
    const url = new URL(req.url);
    const response = routeWorldRequest(url, req, pr, outputs);

    Object.defineProperty(response, "url", { value: req.url });

    return response;
  };
}

function routeWorldRequest(
  url: URL,
  req: { method: string; bodyText: string },
  pr: PrState,
  outputs: RecordedOutputs,
): Response {
  if (url.hostname === "floor.test") {
    return handleFloor(url, req.bodyText, pr, outputs);
  }

  if (url.hostname === "api.github.com") {
    return handleGithub(url.pathname, req, pr);
  }

  return new Response("not found", { status: 404 });
}

function handleFloor(
  url: URL,
  bodyText: string,
  pr: PrState,
  outputs: RecordedOutputs,
): Response {
  if (url.pathname === "/assembly-runs") {
    return floorRunsAnswer(url, pr);
  }

  if (url.pathname === "/station-runs") {
    return jsonResponse({ items: [awaitMergeVisit(pr)] });
  }

  if (url.pathname === "/events") {
    recordFloorEvent(bodyText, outputs);

    return jsonResponse({ ok: true }, 201);
  }

  return jsonResponse({ ok: true });
}

function floorRunsAnswer(url: URL, pr: PrState): Response {
  const line = url.searchParams.get("line");
  const runs = line === "auto-merge" ? [autoMergeRun(pr)] : [];

  return jsonResponse({ items: runs, nextCursor: null });
}

function autoMergeRun(pr: PrState) {
  return {
    id: "run-merge",
    lineId: "auto-merge",
    lineHash: "hash",
    repo: `github.com/${REPO}`,
    subjectKey: `merge_pr_url:https://github.com/${REPO}/pull/${pr.number}`,
    startItems: {
      pr_url: {
        kind: "value",
        ref: `https://github.com/${REPO}/pull/${pr.number}`,
        by: "lore",
      },
      head_sha: { kind: "value", ref: "sha-old", by: "lore" },
    },
    outcome: null,
    reason: null,
    createdAt: "2026-10-03T00:00:00.000Z",
    finishedAt: null,
  };
}

function awaitMergeVisit(pr: PrState) {
  return {
    id: "visit-await-merge",
    runId: "run-merge",
    nodeId: "await-merge",
    iteration: 1,
    stationHash: null,
    agentDefinitionHash: null,
    brief: {
      needs: { pr_url: `https://github.com/${REPO}/pull/${pr.number}` },
      iteration: 1,
    },
    report: null,
    worker: null,
    branch: null,
    requestedBy: null,
    deadline: null,
    resumedFrom: null,
    openedAt: "2026-10-03T00:00:00.000Z",
    finishedAt: null,
    agentSettings: null,
  };
}

function recordFloorEvent(bodyText: string, outputs: RecordedOutputs): void {
  const parsed = JSON.parse(bodyText) as {
    name?: string;
    payload?: { report?: Record<string, unknown> };
  };

  if (parsed.name === "station_run.reported" && parsed.payload?.report) {
    outputs.reports.push(parsed.payload.report);
  }
}

function handleGithub(
  pathname: string,
  req: { method: string; bodyText: string },
  pr: PrState,
): Response {
  if (req.method === "GET") {
    return handleGithubGet(pathname, pr);
  }

  return handleGithubWrite(pathname, req.bodyText, pr);
}

function handleGithubGet(pathname: string, pr: PrState): Response {
  if (pathname === `/repos/${REPO}`) {
    return jsonResponse({ full_name: REPO, default_branch: "main" });
  }

  if (pathname === `/repos/${REPO}/pulls/${pr.number}`) {
    return pullJson(pr);
  }

  if (pathname === `/repos/${REPO}/pulls/${pr.number}/commits`) {
    return commitsJson(pr);
  }

  if (pathname.startsWith(`/repos/${REPO}/compare/`)) {
    return compareJson(pr);
  }

  return handleCheckGet(pathname, pr);
}

function handleCheckGet(pathname: string, pr: PrState): Response {
  if (pathname.endsWith("/check-runs")) {
    return checkRunsJson(pathname, pr);
  }

  if (pathname.endsWith("/status")) {
    return jsonResponse({ state: "success", statuses: [] });
  }

  if (pathname === `/repos/${REPO}/branches/main/protection`) {
    return jsonResponse({ message: "Branch not protected" }, 404);
  }

  return jsonResponse([]);
}

function pullJson(pr: PrState): Response {
  return jsonResponse({
    number: pr.number,
    node_id: `PR_node_${pr.number}`,
    title: `PR ${pr.number}`,
    state: "open",
    draft: false,
    mergeable: true,
    mergeable_state: "clean",
    html_url: `https://github.com/${REPO}/pull/${pr.number}`,
    head: {
      ref: "feat/change",
      sha: pr.headSha,
      repo: { full_name: REPO },
    },
    base: { ref: "main" },
    created_at: PR_CREATED_AT,
    user: { id: 1, login: "alice" },
    auto_merge: null,
    body: "",
  });
}

function commitsJson(pr: PrState): Response {
  const commits = [
    {
      sha: "sha-old",
      commit: {
        message: "feat: change",
        committer: { date: PR_CREATED_AT },
      },
    },
  ];

  if (pr.headSha === "sha-new") {
    commits.push({
      sha: "sha-new",
      commit: {
        message: "Merge branch 'main' into feat/change",
        committer: { date: "2026-11-30T19:00:00Z" },
      },
    });
  }

  return jsonResponse(commits);
}

function compareJson(pr: PrState): Response {
  if (pr.behindBy > 0) {
    return jsonResponse({ status: "behind", behind_by: pr.behindBy });
  }

  return jsonResponse({ status: "identical", behind_by: 0 });
}

function checkRunsJson(pathname: string, pr: PrState): Response {
  if (pathname.includes("/commits/main/")) {
    return jsonResponse({
      total_count: 1,
      check_runs: [checkRunEntry(10, "build", "completed", "success")],
    });
  }
  const sha = pathname.split("/commits/")[1]?.split("/")[0] ?? "";
  const runs = pr.checksBySha.get(sha) ?? [];

  return jsonResponse({ total_count: runs.length, check_runs: runs });
}

function handleGithubWrite(
  pathname: string,
  bodyText: string,
  pr: PrState,
): Response {
  if (/^\/app\/installations\/\d+\/access_tokens$/.test(pathname)) {
    return jsonResponse(
      { token: "ghs_inst_1001", expires_at: "2099-01-01T00:00:00Z" },
      201,
    );
  }

  if (pathname === `/repos/${REPO}/pulls/${pr.number}/update-branch`) {
    return applyBranchUpdate(pr, "MERGE");
  }

  if (pathname === "/graphql") {
    return handleGraphql(bodyText, pr);
  }

  return jsonResponse({ id: 1 }, 201);
}

function handleGraphql(bodyText: string, pr: PrState): Response {
  const parsed = JSON.parse(bodyText) as {
    query?: string;
    variables?: {
      updateMethod?: string;
      input?: { updateMethod?: string };
    };
  };

  if (parsed.query?.includes("updatePullRequestBranch")) {
    return graphqlBranchUpdate(pr, branchUpdateMethod(parsed.variables));
  }

  return jsonResponse({
    data: {
      repository: {
        pullRequest: {
          id: `PR_node_${pr.number}`,
          isDraft: false,
          reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
        },
      },
    },
  });
}

function branchUpdateMethod(variables?: {
  updateMethod?: string;
  input?: { updateMethod?: string };
}): string {
  const direct = variables?.updateMethod;

  return direct ?? variables?.input?.updateMethod ?? "MERGE";
}

function graphqlBranchUpdate(pr: PrState, method: string): Response {
  if (pr.refuseUpdate) {
    return jsonResponse({ errors: [{ message: "Branch cannot be updated" }] });
  }
  advancePrHead(pr, method);

  return jsonResponse({
    data: {
      updatePullRequestBranch: { pullRequest: { id: `PR_node_${pr.number}` } },
    },
  });
}

function applyBranchUpdate(pr: PrState, method: string): Response {
  if (pr.refuseUpdate) {
    return jsonResponse({ message: "Branch cannot be updated" }, 422);
  }
  advancePrHead(pr, method);

  return jsonResponse({ message: "Updating pull request branch." }, 202);
}

function advancePrHead(pr: PrState, method: string): void {
  pr.updateMethods.push(method);
  pr.headSha = "sha-new";
  pr.behindBy = 0;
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

void judgeFloorPullRequest;
