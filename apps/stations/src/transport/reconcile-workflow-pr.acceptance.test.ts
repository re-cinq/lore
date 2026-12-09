import { initPool, resetPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { resetServiceStations } from "../events/runner/service-stations.js";
import { buildServer } from "./server.js";

vi.mock("../work/reconcile-repos/workflow-lock.js", () => ({
  withWorkflowLock: async (
    _pool: unknown,
    _repo: string,
    step: (session: unknown) => Promise<unknown>,
  ) => ({
    held: true,
    value: await step({ holdOnboarding: async () => true }),
  }),
}));

const STATION_TOKEN = "stations-workflow-pr-token";
const GITHUB_TOKEN = "ghp_reconcile_workflow_pr_test";
const NAMED_TOKEN = "ghp_reconcile_workflow_pr_named";
const TOKEN_LOGIN = "lore-svc";
const FIXED_TIMESTAMP = "2026-11-26T04:00:00.000Z";
const INGEST_WORKFLOW_PATH = ".github/workflows/lore-ingest.yml";
const TRACE_IMPACT_WORKFLOW_PATH = ".github/workflows/lore-trace-impact.yml";
const TESTS_WORKFLOW_PATH = ".github/workflows/lore-tests.yml";

const LEGACY_INGEST_WORKFLOW = `name: Lore Context Ingest
on:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  ingest:
    runs-on: ubuntu-latest
    steps:
      - name: Notify Lore to ingest
        env:
          LORE_INGEST_TOKEN: \${{ secrets.LORE_INGEST_TOKEN }}
          LORE_INGEST_URL: \${{ secrets.LORE_INGEST_URL || vars.LORE_API_URL }}
        run: curl -H "Authorization: Bearer \${LORE_INGEST_TOKEN}" "\${LORE_INGEST_URL}/api/ingest"
  graph:
    runs-on: ubuntu-latest
    steps:
      - name: Project specs and ADRs into the graph
        env:
          LORE_INGEST_TOKEN: \${{ secrets.LORE_INGEST_TOKEN }}
          LORE_INGEST_URL: \${{ secrets.LORE_INGEST_URL || vars.LORE_API_URL }}
        run: ./lore-code-trace docs --post
`;

const IDENTITY_INGEST_WORKFLOW = LEGACY_INGEST_WORKFLOW.replaceAll(
  "LORE_INGEST_TOKEN: ${{ secrets.LORE_INGEST_TOKEN }}",
  "LORE_CI_AUTH: identity",
);

const LEGACY_TRACE_IMPACT_WORKFLOW = `name: Lore Spec Impact
on:
  pull_request:
permissions:
  contents: read
  checks: write
  pull-requests: write
jobs:
  impact:
    runs-on: ubuntu-latest
    steps:
      - name: Query Lore impact
        env:
          LORE_INGEST_TOKEN: \${{ secrets.LORE_INGEST_TOKEN }}
          LORE_INGEST_URL: \${{ vars.LORE_API_URL }}
        run: curl -H "Authorization: Bearer \${LORE_INGEST_TOKEN}" "\${LORE_INGEST_URL}/api/repos/impact"
`;

interface RepoRow {
  last_error?: string;
  id: string;
  owner: string;
  name: string;
  full_name: string;
  github_id: string;
  owner_id: string;
  default_branch: string;
  ci_auth_mode: string | null;
  webhook_moved: boolean;
  workflow_moved: boolean;
  token_moved: boolean;
  onboarding_pr_merged: boolean;
  last_ingested_at: string;
  settings: Record<string, unknown>;
}

interface BranchState {
  sha: string;
  files: Map<string, string>;
}

interface PullRecord {
  author?: string;
  number: number;
  title: string;
  body: string;
  headBranch: string;
  headSha: string;
  baseBranch: string;
  state: "open" | "closed";
  mergedAt: string | null;
  labels: string[];
}

interface RepoGithubState {
  row: RepoRow;
  branches: Map<string, BranchState>;
  pulls: PullRecord[];
  nextPrNumber: number;
}

interface ParsedStep {
  name?: string;
  env?: Record<string, string>;
  run?: string;
}

interface ParsedJob {
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  steps?: ParsedStep[];
}

interface ParsedWorkflow {
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  jobs?: Record<string, ParsedJob>;
}

const ORIGINAL_FETCH = globalThis.fetch;

describe("reconcile-repos workflow pull requests (FR-245, FR-246, FR-248, FR-249, FR-281, FR-282, FR-289)", () => {
  const servers: Server[] = [];

  afterEach(async () => {
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetPool();
    resetServiceStations();
    await Promise.all(servers.splice(0).map(closeServer));
  });

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-245",
  })(
    "opens one identity-token pull request updating lore-ingest.yml without LORE_INGEST_TOKEN, granting ingest and graph only id-token write and contents read, and brings lore-trace-impact.yml in the same pull request, updated where present and added where missing",
    async () => {
      const repos = [
        repoRow("r-with-impact", "acme/with-impact", "101", {
          ci_auth_mode: "identity",
          webhook_moved: false,
          workflow_moved: false,
        }),
        repoRow("r-ingest-only", "acme/ingest-only", "102", {
          ci_auth_mode: "identity",
          webhook_moved: true,
          workflow_moved: false,
        }),
      ];
      const github = installGithubStub({
        "acme/with-impact": initialGithubState(repos[0], {
          [INGEST_WORKFLOW_PATH]: LEGACY_INGEST_WORKFLOW,
          [TRACE_IMPACT_WORKFLOW_PATH]: LEGACY_TRACE_IMPACT_WORKFLOW,
        }),
        "acme/ingest-only": initialGithubState(repos[1], {
          [INGEST_WORKFLOW_PATH]: LEGACY_INGEST_WORKFLOW,
        }),
      });
      const api = await startMockLoreApi(servers, repos);

      configureTestEnv(api.baseUrl);
      installRepoPoolStub(repos);

      const response = await invokeReconcileStation();
      const withImpact = inspectWorkflowPrRepo(
        github.repos.get("acme/with-impact"),
      );
      const ingestOnly = inspectWorkflowPrRepo(
        github.repos.get("acme/ingest-only"),
      );

      expect({
        stationStatus: response.statusCode,
        withImpactPrCount: withImpact.prCount,
        ingestOnlyPrCount: ingestOnly.prCount,
        withImpactChangedFiles: withImpact.changedFiles,
        ingestOnlyChangedFiles: ingestOnly.changedFiles,
        withImpactIngest: withImpact.ingest,
        withImpactTrace: withImpact.trace,
        ingestOnlyIngest: ingestOnly.ingest,
        ingestOnlyHasTraceFile: ingestOnly.hasTraceFile,
      }).toEqual({
        stationStatus: 200,
        withImpactPrCount: 1,
        ingestOnlyPrCount: 1,
        withImpactChangedFiles: [
          INGEST_WORKFLOW_PATH,
          TRACE_IMPACT_WORKFLOW_PATH,
        ],
        ingestOnlyChangedFiles: [
          INGEST_WORKFLOW_PATH,
          TRACE_IMPACT_WORKFLOW_PATH,
        ],
        withImpactIngest: {
          mentionsIngestToken: false,
          ingestPermissions: {
            "id-token": "write",
            contents: "read",
          },
          graphPermissions: {
            "id-token": "write",
            contents: "read",
          },
          ingestAsksIdentityToken: true,
          graphRunsCodeTraceWithoutToken: true,
        },
        withImpactTrace: {
          mentionsIngestToken: false,
          idTokenPermission: "write",
          asksIdentityToken: true,
        },
        ingestOnlyIngest: {
          mentionsIngestToken: false,
          ingestPermissions: {
            "id-token": "write",
            contents: "read",
          },
          graphPermissions: {
            "id-token": "write",
            contents: "read",
          },
          ingestAsksIdentityToken: true,
          graphRunsCodeTraceWithoutToken: true,
        },
        ingestOnlyHasTraceFile: true,
      });
    },
    60_000,
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-249",
  })(
    "reuses the open pull request while unmerged, records workflow_moved only after the pull request merges, and reports moved only once both webhook_moved and workflow_moved are true",
    async () => {
      const repos: [RepoRow, RepoRow] = [
        repoRow("r-app", "acme/app", "201", {
          ci_auth_mode: null,
          webhook_moved: false,
          workflow_moved: false,
        }),
        repoRow("r-hook-pending", "acme/hook-pending", "202", {
          ci_auth_mode: null,
          webhook_moved: false,
          workflow_moved: false,
        }),
      ];
      const github = installGithubStub({
        "acme/app": initialGithubState(repos[0], {
          [INGEST_WORKFLOW_PATH]: LEGACY_INGEST_WORKFLOW,
        }),
        "acme/hook-pending": initialGithubState(repos[1], {
          [INGEST_WORKFLOW_PATH]: LEGACY_INGEST_WORKFLOW,
        }),
      });
      const api = await startMockLoreApi(servers, repos);

      configureTestEnv(api.baseUrl);
      installRepoPoolStub(repos);

      const firstRun = await invokeReconcileStation();

      expect(snapshotSweepRun(firstRun, github, repos)).toEqual({
        status: 200,
        summary:
          "repository moves: 0 moved, 2 pending (acme/app, acme/hook-pending), 0 failed",
        appPrCount: 1,
        hookPendingPrCount: 1,
        appMoved: { webhookMoved: false, workflowMoved: false },
        hookPendingMoved: { webhookMoved: false, workflowMoved: false },
      });

      repos[0].webhook_moved = true;
      mergeFirstPull(github.repos.get("acme/hook-pending"));

      const secondRun = await invokeReconcileStation();

      expect(snapshotSweepRun(secondRun, github, repos)).toEqual({
        status: 200,
        summary:
          "repository moves: 0 moved, 2 pending (acme/app, acme/hook-pending), 0 failed",
        appPrCount: 1,
        hookPendingPrCount: 1,
        appMoved: { webhookMoved: true, workflowMoved: false },
        hookPendingMoved: { webhookMoved: false, workflowMoved: true },
      });

      mergeFirstPull(github.repos.get("acme/app"));
      repos[1].webhook_moved = true;

      const thirdRun = await invokeReconcileStation();

      expect(snapshotSweepRun(thirdRun, github, repos)).toEqual({
        status: 200,
        summary:
          "repository moves: 2 moved (acme/app, acme/hook-pending), 0 pending, 0 failed",
        appPrCount: 1,
        hookPendingPrCount: 1,
        appMoved: { webhookMoved: true, workflowMoved: true },
        hookPendingMoved: { webhookMoved: true, workflowMoved: true },
      });
    },
    60_000,
  );

  it("on a plain token, cuts the branch again and opens a new pull request after its own was closed with the branch left behind, and leaves alone a branch that carries somebody else's pull request", async () => {
    const repos = [
      repoRow("r-app", "acme/app", "301", { webhook_moved: true }),
      repoRow("r-taken", "acme/taken", "302", { webhook_moved: true }),
    ];
    const github = installGithubStub(
      {
        "acme/app": initialGithubState(repos[0], {
          [INGEST_WORKFLOW_PATH]: LEGACY_INGEST_WORKFLOW,
        }),
        "acme/taken": initialGithubState(repos[1], {
          [INGEST_WORKFLOW_PATH]: LEGACY_INGEST_WORKFLOW,
        }),
      },
      TOKEN_LOGIN,
    );
    const api = await startMockLoreApi(servers, repos);

    configureTestEnv(api.baseUrl);
    vi.stubEnv("GITHUB_TOKEN", NAMED_TOKEN);
    installRepoPoolStub(repos);
    await invokeReconcileStation();
    const app = github.repos.get("acme/app")!;
    const taken = github.repos.get("acme/taken")!;

    app.pulls[0].state = "closed";
    taken.pulls[0].author = "mallory";
    taken.pulls[0].state = "closed";
    const takenHead = taken.branches.get(taken.pulls[0].headBranch)?.sha;

    const second = await invokeReconcileStation();

    expect({
      summary: summaryOf(second),
      app: app.pulls.map((pull) => pull.state),
      taken: taken.pulls.map((pull) => pull.state),
      takenHeadKept:
        taken.branches.get(taken.pulls[0].headBranch)?.sha === takenHead,
    }).toEqual({
      summary:
        "repository moves: 0 moved, 1 pending (acme/app), 1 failed (acme/taken)",
      app: ["closed", "open"],
      taken: ["closed"],
      takenHeadKept: true,
    });
  }, 60_000);

  it("fails the repository and opens no pull request, cuts no branch and records nothing as moved when GitHub refuses the read of a workflow: a token-mode repository's lore-ingest.yml in the identity form is not taken for missing, and neither is an identity repository's lore-tests.yml", async () => {
    const repos = [
      repoRow("r-ingest", "acme/ingest-unread", "401", {
        ci_auth_mode: "token",
      }),
      repoRow("r-tests", "acme/tests-unread", "402", {
        webhook_moved: true,
        workflow_moved: true,
      }),
    ];
    const github = installGithubStub(
      {
        "acme/ingest-unread": initialGithubState(repos[0], {
          [INGEST_WORKFLOW_PATH]: IDENTITY_INGEST_WORKFLOW,
        }),
        "acme/tests-unread": initialGithubState(repos[1], {
          [INGEST_WORKFLOW_PATH]: LEGACY_INGEST_WORKFLOW,
          [TESTS_WORKFLOW_PATH]: "name: Lore Tests\n",
        }),
      },
      TOKEN_LOGIN,
      {
        [`/repos/acme/ingest-unread/contents/${INGEST_WORKFLOW_PATH}`]: 403,
        [`/repos/acme/tests-unread/contents/${TESTS_WORKFLOW_PATH}`]: 500,
      },
    );
    const api = await startMockLoreApi(servers, repos);

    configureTestEnv(api.baseUrl);
    installRepoPoolStub(repos);

    const run = await invokeReconcileStation();

    expect({
      summary: summaryOf(run),
      written: [...github.repos.values()].map((state) => ({
        pulls: state.pulls.length,
        branches: [...state.branches.keys()],
      })),
      moved: repos.map((row) => row.workflow_moved),
      errors: repos.map((row) => row.last_error),
    }).toEqual({
      summary:
        "repository moves: 0 moved, 0 pending, 2 failed (acme/ingest-unread, acme/tests-unread)",
      written: [
        { pulls: 0, branches: ["main"] },
        { pulls: 0, branches: ["main"] },
      ],
      moved: [false, true],
      errors: ["workflow: HttpError: GitHub could not answer", undefined],
    });
  }, 60_000);
});

function inspectWorkflowPrRepo(state: RepoGithubState | undefined) {
  enforceTrue(state, Error, "missing repo state");
  const headBranch = state.pulls[0]?.headBranch;
  const branch = headBranch ? state.branches.get(headBranch) : undefined;

  return {
    prCount: state.pulls.length,
    changedFiles: changedFilesOnBranch(state, headBranch),
    ingest: summarizeIngestWorkflow(branchFile(branch, INGEST_WORKFLOW_PATH)),
    trace: summarizeTraceWorkflow(
      branchFile(branch, TRACE_IMPACT_WORKFLOW_PATH),
    ),
    hasTraceFile: Boolean(branch?.files.has(TRACE_IMPACT_WORKFLOW_PATH)),
  };
}

function branchFile(branch: BranchState | undefined, filePath: string): string {
  return branch?.files.get(filePath) ?? "";
}

function snapshotSweepRun(
  run: { statusCode: number; result?: unknown },
  github: { repos: Map<string, RepoGithubState> },
  repos: [RepoRow, RepoRow],
) {
  return {
    status: run.statusCode,
    summary: summaryOf(run),
    appPrCount: pullCountOf(github, "acme/app"),
    hookPendingPrCount: pullCountOf(github, "acme/hook-pending"),
    appMoved: moveFlagsOf(repos[0]),
    hookPendingMoved: moveFlagsOf(repos[1]),
  };
}

function pullCountOf(
  github: { repos: Map<string, RepoGithubState> },
  fullName: string,
): number {
  return github.repos.get(fullName)?.pulls.length ?? 0;
}

function invokeReconcileStation() {
  return buildServer().inject({
    method: "POST",
    url: "/api/stations/reconcile-repos",
    headers: { authorization: `Bearer ${STATION_TOKEN}` },
  });
}

function summaryOf(response: { result?: unknown }): string | undefined {
  return ((response.result ?? {}) as { summary?: string }).summary;
}

function moveFlagsOf(row: RepoRow) {
  return {
    webhookMoved: row.webhook_moved,
    workflowMoved: row.workflow_moved,
  };
}

function repoRow(
  id: string,
  fullName: string,
  githubId: string,
  overrides: Partial<RepoRow> = {},
): RepoRow {
  const [owner, name] = fullName.split("/");

  return {
    id,
    owner,
    name,
    full_name: fullName,
    github_id: githubId,
    owner_id: "42",
    default_branch: "main",
    ci_auth_mode: "identity",
    webhook_moved: false,
    workflow_moved: false,
    token_moved: false,
    onboarding_pr_merged: true,
    last_ingested_at: FIXED_TIMESTAMP,
    settings: {},
    ...overrides,
  };
}

function initialGithubState(
  row: RepoRow,
  files: Record<string, string>,
): RepoGithubState {
  const branches = new Map<string, BranchState>();

  branches.set(row.default_branch, {
    sha: "sha-main-0",
    files: new Map(Object.entries(files)),
  });

  return {
    row,
    branches,
    pulls: [],
    nextPrNumber: 1,
  };
}

function mergeFirstPull(state: RepoGithubState | undefined): void {
  const pull = state?.pulls[0];

  if (!state || !pull) {
    return;
  }

  const head = state.branches.get(pull.headBranch);
  const base = state.branches.get(pull.baseBranch);

  copyBranchFiles(head, base);
  pull.state = "closed";
  pull.mergedAt = FIXED_TIMESTAMP;
}

function copyBranchFiles(
  head: BranchState | undefined,
  base: BranchState | undefined,
): void {
  if (!head || !base) {
    return;
  }

  for (const [filePath, content] of head.files.entries()) {
    base.files.set(filePath, content);
  }

  base.sha = head.sha;
}

function changedFilesOnBranch(
  state: RepoGithubState | undefined,
  headBranch: string | undefined,
): string[] {
  if (!state || !headBranch) {
    return [];
  }

  return diffBranchFiles(
    state.branches.get(state.row.default_branch),
    state.branches.get(headBranch),
  );
}

function diffBranchFiles(
  base: BranchState | undefined,
  head: BranchState | undefined,
): string[] {
  if (!base || !head) {
    return [];
  }

  return [...head.files.entries()]
    .filter(([filePath, content]) => base.files.get(filePath) !== content)
    .map(([filePath]) => filePath)
    .sort();
}

function summarizeIngestWorkflow(yamlText: string) {
  if (!yamlText) {
    return null;
  }

  const parsed = parse(yamlText) as ParsedWorkflow;

  return {
    mentionsIngestToken: yamlText.includes("LORE_INGEST_TOKEN"),
    ingestPermissions: effectivePermissions(parsed, "ingest"),
    graphPermissions: effectivePermissions(parsed, "graph"),
    ingestAsksIdentityToken: stepsAskIngestIdentityToken(
      jobSteps(parsed, "ingest"),
    ),
    graphRunsCodeTraceWithoutToken: stepsRunCodeTraceWithoutToken(
      jobSteps(parsed, "graph"),
    ),
  };
}

function stepsAskIngestIdentityToken(steps: ParsedStep[]): boolean {
  return steps.some((step) => stepAsksIngestIdentityToken(step.run ?? ""));
}

function stepAsksIngestIdentityToken(run: string): boolean {
  return (
    run.includes("ACTIONS_ID_TOKEN_REQUEST_URL") && run.includes("/api/ingest")
  );
}

function stepsRunCodeTraceWithoutToken(steps: ParsedStep[]): boolean {
  const runsTrace = steps.some((step) =>
    (step.run ?? "").includes("lore-code-trace"),
  );
  const readsIngestToken = steps.some(
    (step) => "LORE_INGEST_TOKEN" in (step.env ?? {}),
  );

  return runsTrace && !readsIngestToken;
}

function summarizeTraceWorkflow(yamlText: string) {
  if (!yamlText) {
    return null;
  }

  const parsed = parse(yamlText) as ParsedWorkflow;
  const permissions = effectivePermissions(parsed, "impact");

  return {
    mentionsIngestToken: yamlText.includes("LORE_INGEST_TOKEN"),
    idTokenPermission: permissions?.["id-token"] ?? null,
    asksIdentityToken: jobSteps(parsed, "impact").some((step) =>
      (step.run ?? "").includes("ACTIONS_ID_TOKEN_REQUEST_URL"),
    ),
  };
}

function jobSteps(parsed: ParsedWorkflow, jobName: string): ParsedStep[] {
  return parsed.jobs?.[jobName]?.steps ?? [];
}

function effectivePermissions(
  parsed: ParsedWorkflow,
  jobName: string,
): Record<string, string> | null {
  return parsed.jobs?.[jobName]?.permissions ?? parsed.permissions ?? null;
}

function configureTestEnv(loreApiUrl: string): void {
  vi.stubEnv("LORE_STATION_TOKEN", STATION_TOKEN);
  vi.stubEnv("LORE_API_URL", loreApiUrl);
  vi.stubEnv("GITHUB_TOKEN", GITHUB_TOKEN);
  vi.stubEnv("GITHUB_HOST", undefined);
  vi.stubEnv("GITHUB_APP_ID", undefined);
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", undefined);
  vi.stubEnv("GITHUB_APP_INSTALLATION_ID", undefined);
  vi.stubEnv("LORE_DB_HOST", "127.0.0.1");
  vi.stubEnv("LORE_DB_PORT", "5432");
  vi.stubEnv("LORE_DB_USER", "lore");
  vi.stubEnv("LORE_DB_PASSWORD", "lore");
  vi.stubEnv("LORE_DB_NAME", "lore");
  initPool();
}

function installRepoPoolStub(repos: RepoRow[]): void {
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation((async (
    sql: unknown,
    params: unknown[] = [],
  ) => runRepoSql(repos, String(sql), params)) as never);
}

function runRepoSql(repos: RepoRow[], sql: string, params: unknown[]) {
  if (/^\s*UPDATE\s+lore\.repos\b/i.test(sql)) {
    const matched = matchRepoRows(repos, sql, params);

    for (const row of matched) {
      applyRepoUpdate(row, sql, params);
    }

    return { rows: [], rowCount: matched.length };
  }

  if (/\bFROM\s+lore\.repos\b/i.test(sql)) {
    const rows = matchRepoRows(repos, sql, params).map((row) => ({ ...row }));

    return { rows, rowCount: rows.length };
  }

  return { rows: [], rowCount: 0 };
}

function matchRepoRows(
  repos: RepoRow[],
  sql: string,
  params: unknown[],
): RepoRow[] {
  const stringParams = params
    .filter((param) => typeof param === "string")
    .map((param) => param.toLowerCase());

  if (stringParams.length === 0) {
    return /onboarding_pr_merged\s*=\s*true/i.test(sql)
      ? repos.filter((row) => row.onboarding_pr_merged)
      : repos;
  }

  return repos.filter((row) =>
    [row.full_name, row.id, row.github_id].some((field) =>
      stringParams.includes(field.toLowerCase()),
    ),
  );
}

function applyRepoUpdate(row: RepoRow, sql: string, params: unknown[]): void {
  if (/workflow_moved\s*=\s*true/i.test(sql)) {
    row.workflow_moved = true;
  }

  const workflowParam = /workflow_moved\s*=\s*\$(\d+)/i.exec(sql);

  if (workflowParam) {
    row.workflow_moved = Boolean(params[Number(workflowParam[1]) - 1]);
  }

  if (/last_error\s*=\s*\$2/i.test(sql)) {
    row.last_error = String(params[1]);
  }

  if (/webhook_moved\s*=\s*true/i.test(sql)) {
    row.webhook_moved = true;
  }
}

async function startMockLoreApi(
  servers: Server[],
  repos: RepoRow[],
): Promise<{ baseUrl: string }> {
  const server = createServer((req, res) =>
    answerLoreReconcile(repos, req, res),
  );

  servers.push(server);

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const { port } = server.address() as AddressInfo;

  return { baseUrl: `http://127.0.0.1:${port}` };
}

interface MockHttpResponse {
  writeHead: (
    status: number,
    headers?: Record<string, string>,
  ) => {
    end: (body?: string) => void;
  };
  end: (body?: string) => void;
}

function answerLoreReconcile(
  repos: RepoRow[],
  req: { url?: string; method?: string },
  res: MockHttpResponse,
): void {
  const repoName = matchReconcileRepoPath(req);

  if (!repoName) {
    res.writeHead(404).end();

    return;
  }

  const repo = repos.find((entry) => entry.full_name === repoName);

  if (!repo) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));

    return;
  }

  writeReconcileAnswer(repo, res);
}

function matchReconcileRepoPath(req: {
  url?: string;
  method?: string;
}): string | null {
  if (req.method !== "POST") {
    return null;
  }

  const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  const match = /^\/api\/repos\/([^/]+\/[^/]+)\/reconcile$/.exec(pathname);

  return match ? match[1] : null;
}

function writeReconcileAnswer(repo: RepoRow, res: MockHttpResponse): void {
  const ciAuth = repo.ci_auth_mode ? "kept" : "set";

  repo.ci_auth_mode = repo.ci_auth_mode ?? "identity";
  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      webhook: repo.webhook_moved ? "moved" : "pending",
      ci_auth: ciAuth,
      errors: [],
    }),
  );
}

function installGithubStub(
  initial: Record<string, RepoGithubState>,
  tokenLogin?: string,
  unreadable: Record<string, number> = {},
) {
  const repos = new Map(Object.entries(initial));

  globalThis.fetch = async (input, init) => {
    const req = await readFetchRequest(input, init);
    const url = new URL(req.url);

    if (url.hostname !== "api.github.com") {
      return ORIGINAL_FETCH(input, init);
    }

    if (url.pathname === "/user") {
      return tokenLogin
        ? jsonResponse({ login: tokenLogin, id: 77 })
        : jsonResponse({ message: "Bad credentials" }, 401);
    }

    const refused = unreadable[decodeURIComponent(url.pathname)];

    if (refused && req.method === "GET") {
      return jsonResponse({ message: "GitHub could not answer" }, refused);
    }

    return routeGithubRequest(repos, {
      method: req.method,
      pathname: decodeURIComponent(url.pathname),
      searchParams: url.searchParams,
      bodyText: req.bodyText,
    });
  };

  return { repos };
}

interface GithubRequest {
  method: string;
  pathname: string;
  searchParams: URLSearchParams;
  bodyText: string;
}

function routeGithubRequest(
  repos: Map<string, RepoGithubState>,
  req: GithubRequest,
): Response {
  const repoMatch = /^\/repos\/([^/]+\/[^/]+)(?:\/(.*))?$/.exec(req.pathname);

  if (!repoMatch) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  const state = repos.get(repoMatch[1]);

  if (!state) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  return dispatchRepoSubpath(state, repoMatch[2] ?? "", req);
}

function dispatchRepoSubpath(
  state: RepoGithubState,
  subPath: string,
  req: GithubRequest,
): Response {
  return (
    handleRepoRootRequest(state, subPath, req) ??
    handleContentRequest(state, subPath, req) ??
    handleGitRefRequest(state, subPath, req) ??
    handlePullRequest(state, subPath, req) ??
    jsonResponse({ message: "Not Found" }, 404)
  );
}

function handleRepoRootRequest(
  state: RepoGithubState,
  subPath: string,
  req: GithubRequest,
): Response | null {
  return subPath === "" && req.method === "GET"
    ? repoMetadataResponse(state.row)
    : null;
}

function repoMetadataResponse(row: RepoRow): Response {
  return jsonResponse({
    id: Number(row.github_id),
    name: row.name,
    full_name: row.full_name,
    default_branch: row.default_branch,
    owner: { id: Number(row.owner_id), login: row.owner },
  });
}

function handleContentRequest(
  state: RepoGithubState,
  subPath: string,
  req: GithubRequest,
): Response | null {
  if (!subPath.startsWith("contents/")) {
    return null;
  }

  const filePath = subPath.slice("contents/".length);

  if (req.method === "GET") {
    return readFileAtRef(state, filePath, req.searchParams.get("ref"));
  }

  if (req.method === "PUT") {
    return writeFileToBranch(state, filePath, req.bodyText);
  }

  return null;
}

function readFileAtRef(
  state: RepoGithubState,
  filePath: string,
  rawRef: string | null,
): Response {
  const ref = (rawRef ?? state.row.default_branch).replace(/^heads\//, "");
  const branch = branchAt(state, ref);
  const content = branch?.files.get(filePath);

  if (content === undefined) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  return jsonResponse({
    type: "file",
    encoding: "base64",
    path: filePath,
    sha: shaOf(content),
    content: Buffer.from(content).toString("base64"),
  });
}

function writeFileToBranch(
  state: RepoGithubState,
  filePath: string,
  bodyText: string,
): Response {
  const payload = JSON.parse(bodyText) as {
    branch: string;
    content: string;
  };
  const branch = state.branches.get(payload.branch);

  if (!branch) {
    return jsonResponse({ message: "Branch not found" }, 404);
  }

  const decoded = Buffer.from(payload.content, "base64").toString("utf8");

  branch.files.set(filePath, decoded);
  branch.sha = shaOf(`${branch.sha}:${filePath}:${decoded}`);

  return jsonResponse(
    {
      content: { path: filePath, sha: shaOf(decoded) },
      commit: { sha: branch.sha },
    },
    200,
  );
}

function handleGitRefRequest(
  state: RepoGithubState,
  subPath: string,
  req: GithubRequest,
): Response | null {
  const getRefMatch = /^git\/refs?\/heads\/(.+)$/.exec(subPath);

  if (getRefMatch) {
    return handleNamedHeadRefRequest(state, getRefMatch[1], req.method);
  }

  if (subPath === "git/refs" && req.method === "POST") {
    return createBranchRef(state, req.bodyText);
  }

  return null;
}

function handleNamedHeadRefRequest(
  state: RepoGithubState,
  branchName: string,
  method: string,
): Response | null {
  if (method === "GET") {
    return readBranchRefResponse(state, branchName);
  }

  if (method === "DELETE") {
    state.branches.delete(branchName);

    return new Response(null, { status: 204 });
  }

  return null;
}

function readBranchRefResponse(
  state: RepoGithubState,
  branchName: string,
): Response {
  const branch = state.branches.get(branchName);

  return branch
    ? jsonResponse({
        ref: `refs/heads/${branchName}`,
        object: { sha: branch.sha },
      })
    : jsonResponse({ message: "Not Found" }, 404);
}

function createBranchRef(state: RepoGithubState, bodyText: string): Response {
  const payload = JSON.parse(bodyText) as { ref: string; sha: string };
  const branchName = payload.ref.replace(/^refs\/heads\//, "");

  if (state.branches.has(branchName)) {
    return jsonResponse({ message: "Reference already exists" }, 422);
  }

  const source = [...state.branches.values()].find(
    (entry) => entry.sha === payload.sha,
  );

  state.branches.set(branchName, {
    sha: payload.sha,
    files: new Map(source?.files ?? []),
  });

  return jsonResponse({ ref: payload.ref, object: { sha: payload.sha } }, 201);
}

function handlePullRequest(
  state: RepoGithubState,
  subPath: string,
  req: GithubRequest,
): Response | null {
  if (subPath === "pulls" && req.method === "GET") {
    return listPullsResponse(state, req.searchParams);
  }

  if (subPath === "pulls" && req.method === "POST") {
    return createPullResponse(state, req.bodyText);
  }

  return (
    handleSinglePullRequest(state, subPath, req) ??
    handlePullLabelsRequest(state, subPath, req)
  );
}

function handleSinglePullRequest(
  state: RepoGithubState,
  subPath: string,
  req: GithubRequest,
): Response | null {
  const pullMatch = /^pulls\/(\d+)$/.exec(subPath);

  if (!pullMatch || req.method !== "GET") {
    return null;
  }

  const pull = state.pulls.find(
    (entry) => entry.number === Number(pullMatch[1]),
  );

  return pull
    ? jsonResponse(octokitPull(state.row.full_name, pull))
    : jsonResponse({ message: "Not Found" }, 404);
}

function handlePullLabelsRequest(
  state: RepoGithubState,
  subPath: string,
  req: GithubRequest,
): Response | null {
  const labelsMatch = /^issues\/(\d+)\/labels$/.exec(subPath);

  if (!labelsMatch || req.method !== "POST") {
    return null;
  }

  const pull = state.pulls.find(
    (entry) => entry.number === Number(labelsMatch[1]),
  );

  if (!pull) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  const payload = JSON.parse(bodyOrEmpty(req.bodyText)) as {
    labels?: string[];
  };

  pull.labels.push(...(payload.labels ?? []));

  return jsonResponse(pull.labels.map((name) => ({ name })));
}

function listPullsResponse(
  state: RepoGithubState,
  searchParams: URLSearchParams,
): Response {
  const filterState = searchParams.get("state") ?? "open";
  const headParam = searchParams.get("head");
  const headBranch = headParam?.includes(":")
    ? headParam.split(":")[1]
    : headParam;
  const matched = state.pulls.filter((pull) => {
    const stateOk = filterState === "all" || pull.state === filterState;
    const headOk = !headBranch || pull.headBranch === headBranch;

    return stateOk && headOk;
  });

  return jsonResponse(
    matched.map((pull) => octokitPull(state.row.full_name, pull)),
  );
}

function createPullResponse(
  state: RepoGithubState,
  bodyText: string,
): Response {
  const payload = JSON.parse(bodyText) as {
    title: string;
    body?: string;
    head: string;
    base?: string;
  };
  const baseBranch = payload.base ?? state.row.default_branch;
  const headSha = state.branches.get(payload.head)?.sha ?? "sha-head";
  const pull: PullRecord = {
    number: state.nextPrNumber++,
    title: payload.title,
    body: payload.body ?? "",
    headBranch: payload.head,
    headSha,
    baseBranch,
    state: "open",
    mergedAt: null,
    labels: [],
  };

  state.pulls.push(pull);

  return jsonResponse(octokitPull(state.row.full_name, pull), 201);
}

function octokitPull(fullName: string, pull: PullRecord) {
  return {
    number: pull.number,
    node_id: `PR_${pull.number}`,
    title: pull.title,
    body: pull.body,
    state: pull.state,
    merged: Boolean(pull.mergedAt),
    merged_at: pull.mergedAt,
    created_at: FIXED_TIMESTAMP,
    html_url: `https://github.com/${fullName}/pull/${pull.number}`,
    draft: false,
    user: { login: pull.author ?? TOKEN_LOGIN },
    labels: pull.labels.map((name) => ({ name })),
    head: {
      ref: pull.headBranch,
      sha: pull.headSha,
      repo: { full_name: fullName },
    },
    base: { ref: pull.baseBranch },
    changed_files: 1,
    additions: 1,
    deletions: 1,
    comments: 0,
    review_comments: 0,
  };
}

function bodyOrEmpty(text: string): string {
  return text || "{}";
}

function shaOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

async function readFetchRequest(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<{ method: string; url: string; bodyText: string }> {
  if (input instanceof Request) {
    return {
      method: (init?.method ?? input.method).toUpperCase(),
      url: input.url,
      bodyText: await input.clone().text(),
    };
  }

  return readInitFetchRequest(String(input), init);
}

function readInitFetchRequest(
  url: string,
  init?: RequestInit,
): { method: string; url: string; bodyText: string } {
  return {
    method: (init?.method ?? "GET").toUpperCase(),
    url,
    bodyText: typeof init?.body === "string" ? init.body : "",
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  enforceTrue(status >= 100, Error, `invalid status ${status}`);

  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function branchAt(state: RepoGithubState, ref: string) {
  return (
    state.branches.get(ref) ??
    [...state.branches.values()].find((branch) => branch.sha === ref)
  );
}
