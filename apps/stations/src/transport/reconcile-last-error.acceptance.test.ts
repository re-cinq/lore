import { initPool, resetPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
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

const STATION_TOKEN = "stations-last-error-token";
const GITHUB_TOKEN = "ghp_reconcile_last_error_test";
const FIXED_TIMESTAMP = "2026-11-26T04:00:00.000Z";
const INGEST_WORKFLOW_PATH = ".github/workflows/lore-ingest.yml";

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
`;

const MOVED_INGEST_WORKFLOW = LEGACY_INGEST_WORKFLOW.replace(
  "LORE_INGEST_TOKEN: ${{ secrets.LORE_INGEST_TOKEN }}",
  "LORE_CI_AUTH: identity",
);

interface RepoRow {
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
  last_error: string | null;
  onboarding_pr_merged: boolean;
  last_ingested_at: string;
  settings: Record<string, unknown>;
}

interface BranchState {
  sha: string;
  files: Map<string, string>;
}

interface PullRecord {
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
  pullsListFailure: { status: number; message: string } | null;
  refCreateFailure: { status: number; message: string } | null;
  secretPutFailure: { status: number; message: string } | null;
}

interface SodiumBox {
  ready: Promise<void>;
  base64_variants: { ORIGINAL: number };
  crypto_box_keypair: () => { publicKey: Uint8Array; privateKey: Uint8Array };
  to_base64: (bytes: Uint8Array, variant: number) => string;
}

interface LoreApiState {
  repos: RepoRow[];
  mintFailure: Map<string, { status: number; body: unknown }>;
  mintSequence: number;
}

const ORIGINAL_FETCH = globalThis.fetch;

describe("reconcile-repos last_error recording (FR-368)", () => {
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
    spec: "specs/machine-callers-own-credentials/spec.md#FR-368",
  })(
    "records a failed workflow pull request error on lore.repos.last_error, replaces it on a subsequent failure, and clears it when the workflow step succeeds",
    async () => {
      const wfApp = repoRow("r-wf", "acme/wf-app", "101", {
        ci_auth_mode: "identity",
        webhook_moved: true,
        workflow_moved: false,
      });
      const cleanApp = repoRow("r-clean", "acme/clean", "102", {
        ci_auth_mode: "identity",
        webhook_moved: true,
        workflow_moved: true,
      });
      const repos = [wfApp, cleanApp];
      const github = await installGithubStub({
        "acme/wf-app": initialGithubState(wfApp, {
          [INGEST_WORKFLOW_PATH]: LEGACY_INGEST_WORKFLOW,
        }),
        "acme/clean": initialGithubState(cleanApp, {
          [INGEST_WORKFLOW_PATH]: MOVED_INGEST_WORKFLOW,
        }),
      });
      const api = await startMockLoreApi(servers, repos);

      configureTestEnv(api.baseUrl);
      installRepoPoolStub(repos);

      const wfGithub = requireGithubState(github, "acme/wf-app");

      wfGithub.pullsListFailure = {
        status: 403,
        message: "Resource not accessible by integration",
      };
      const firstRun = await invokeReconcileStation();
      const firstError = wfApp.last_error;

      expect({
        status: firstRun.statusCode,
        summary: summaryOf(firstRun.payload),
        workflowMoved: wfApp.workflow_moved,
        hasError: hasText(firstError),
        cleanError: cleanApp.last_error,
      }).toEqual({
        status: 200,
        summary:
          "repository moves: 1 moved (acme/clean), 0 pending, 1 failed (acme/wf-app)",
        workflowMoved: false,
        hasError: true,
        cleanError: null,
      });

      wfGithub.pullsListFailure = null;
      wfGithub.refCreateFailure = {
        status: 500,
        message: "Internal Server Error",
      };
      const secondRun = await invokeReconcileStation();
      const secondError = wfApp.last_error;

      expect({
        status: secondRun.statusCode,
        summary: summaryOf(secondRun.payload),
        workflowMoved: wfApp.workflow_moved,
        replacedError: Boolean(
          hasText(secondError) && secondError !== firstError,
        ),
      }).toEqual({
        status: 200,
        summary:
          "repository moves: 1 moved (acme/clean), 0 pending, 1 failed (acme/wf-app)",
        workflowMoved: false,
        replacedError: true,
      });

      wfGithub.refCreateFailure = null;
      const thirdRun = await invokeReconcileStation();

      expect({
        status: thirdRun.statusCode,
        summary: summaryOf(thirdRun.payload),
        prCount: wfGithub.pulls.length,
        lastError: wfApp.last_error,
      }).toEqual({
        status: 200,
        summary:
          "repository moves: 1 moved (acme/clean), 1 pending (acme/wf-app), 0 failed",
        prCount: 1,
        lastError: null,
      });
    },
    60_000,
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-368",
  })(
    "records a failed token-mode secret move error on lore.repos.last_error, replaces it on a subsequent failure, and clears it when the secret move succeeds",
    async () => {
      const tokApp = repoRow("r-tok", "acme/tok-app", "201", {
        ci_auth_mode: "token",
        webhook_moved: true,
        workflow_moved: false,
        token_moved: false,
      });
      const repos = [tokApp];
      const github = await installGithubStub({
        "acme/tok-app": initialGithubState(tokApp, {
          [INGEST_WORKFLOW_PATH]: LEGACY_INGEST_WORKFLOW,
        }),
      });
      const api = await startMockLoreApi(servers, repos);

      configureTestEnv(api.baseUrl);
      installRepoPoolStub(repos);

      const tokGithub = requireGithubState(github, "acme/tok-app");

      api.state.mintFailure.set("acme/tok-app", {
        status: 500,
        body: { error: "ci_token_mint_failed" },
      });
      const firstRun = await invokeReconcileStation();
      const firstError = tokApp.last_error;

      expect({
        status: firstRun.statusCode,
        summary: summaryOf(firstRun.payload),
        tokenMoved: tokApp.token_moved,
        hasError: hasText(firstError),
      }).toEqual({
        status: 200,
        summary:
          "repository moves: 0 moved, 0 pending, 1 failed (acme/tok-app)",
        tokenMoved: false,
        hasError: true,
      });

      api.state.mintFailure.delete("acme/tok-app");
      tokGithub.secretPutFailure = {
        status: 403,
        message: "secret write forbidden",
      };
      const secondRun = await invokeReconcileStation();
      const secondError = tokApp.last_error;

      expect({
        status: secondRun.statusCode,
        summary: summaryOf(secondRun.payload),
        tokenMoved: tokApp.token_moved,
        replacedError: Boolean(
          hasText(secondError) && secondError !== firstError,
        ),
      }).toEqual({
        status: 200,
        summary:
          "repository moves: 0 moved, 0 pending, 1 failed (acme/tok-app)",
        tokenMoved: false,
        replacedError: true,
      });

      tokGithub.secretPutFailure = null;
      const thirdRun = await invokeReconcileStation();

      expect({
        status: thirdRun.statusCode,
        summary: summaryOf(thirdRun.payload),
        tokenMoved: tokApp.token_moved,
        lastError: tokApp.last_error,
      }).toEqual({
        status: 200,
        summary:
          "repository moves: 1 moved (acme/tok-app), 0 pending, 0 failed",
        tokenMoved: true,
        lastError: null,
      });
    },
    60_000,
  );
});

function hasText(value: string | null): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function requireGithubState(
  github: { repos: Map<string, RepoGithubState> },
  fullName: string,
): RepoGithubState {
  const state = github.repos.get(fullName);

  enforceTrue(state !== undefined, Error, `missing repo state ${fullName}`);

  return state;
}

function invokeReconcileStation() {
  return buildServer().inject({
    method: "POST",
    url: "/api/stations/reconcile-repos",
    headers: { authorization: `Bearer ${STATION_TOKEN}` },
  });
}

function summaryOf(payload: string): string {
  const parsed = JSON.parse(payload) as { summary?: string };

  return parsed.summary ?? payload;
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
    last_error: null,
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
  const branches = new Map<string, BranchState>([
    [
      row.default_branch,
      { sha: "sha-main-0", files: new Map(Object.entries(files)) },
    ],
  ]);

  return {
    row,
    branches,
    pulls: [],
    nextPrNumber: 1,
    pullsListFailure: null,
    refCreateFailure: null,
    secretPutFailure: null,
  };
}

function configureTestEnv(loreApiUrl: string): void {
  vi.stubEnv("LORE_STATION_TOKEN", STATION_TOKEN);
  vi.stubEnv("LORE_API_URL", loreApiUrl);
  vi.stubEnv("GITHUB_TOKEN", GITHUB_TOKEN);
  vi.stubEnv("GITHUB_APP_ID", "");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "");
  vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "");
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
  if (
    /WHERE[\s\S]*\blast_error\s+IS\s+NOT\s+NULL\b/i.test(sql) &&
    row.last_error === null
  ) {
    return;
  }

  applyBooleanUpdate(row, "workflow_moved", sql, params);
  applyBooleanUpdate(row, "token_moved", sql, params);
  applyBooleanUpdate(row, "webhook_moved", sql, params);
  applyLastErrorUpdate(row, sql, params);
}

function applyBooleanUpdate(
  row: RepoRow,
  column: "workflow_moved" | "token_moved" | "webhook_moved",
  sql: string,
  params: unknown[],
): void {
  if (new RegExp(`\\b${column}\\s*=\\s*true\\b`, "i").test(sql)) {
    row[column] = true;
  }

  if (new RegExp(`\\b${column}\\s*=\\s*false\\b`, "i").test(sql)) {
    row[column] = false;
  }

  const paramMatch = new RegExp(`\\b${column}\\s*=\\s*\\$(\\d+)`, "i").exec(
    sql,
  );

  if (paramMatch) {
    row[column] = Boolean(params[Number(paramMatch[1]) - 1]);
  }
}

function applyLastErrorUpdate(
  row: RepoRow,
  sql: string,
  params: unknown[],
): void {
  if (/\blast_error\s*=\s*null\b/i.test(sql)) {
    row.last_error = keptByPrefix(row.last_error, sql, params);

    return;
  }

  const paramMatch = /\blast_error\s*=\s*\$(\d+)/i.exec(sql);

  if (!paramMatch) {
    return;
  }

  const value = params[Number(paramMatch[1]) - 1];

  row.last_error = value === null ? null : String(value);
}

function keptByPrefix(
  current: string | null,
  sql: string,
  params: unknown[],
): string | null {
  const like = /\blast_error\s+LIKE\s+\$(\d+)/i.exec(sql);
  const prefix = like
    ? String(params[Number(like[1]) - 1]).replace(/%$/, "")
    : "";

  return current !== null && !current.startsWith(prefix) ? current : null;
}

async function startMockLoreApi(
  servers: Server[],
  repos: RepoRow[],
): Promise<{ baseUrl: string; state: LoreApiState }> {
  const state: LoreApiState = {
    repos,
    mintFailure: new Map(),
    mintSequence: 0,
  };
  const server = createServer((req, res) => answerLoreRequest(state, req, res));

  servers.push(server);

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const { port } = server.address() as AddressInfo;

  return { baseUrl: `http://127.0.0.1:${port}`, state };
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

function answerLoreRequest(
  state: LoreApiState,
  req: { url?: string; method?: string },
  res: MockHttpResponse,
): void {
  if (req.method !== "POST") {
    res.writeHead(404).end();

    return;
  }

  const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  const reconcileMatch = /^\/api\/repos\/([^/]+\/[^/]+)\/reconcile$/.exec(
    pathname,
  );

  if (reconcileMatch) {
    answerReconcile(state.repos, reconcileMatch[1], res);

    return;
  }

  const tokenMatch = /^\/api\/repos\/([^/]+\/[^/]+)\/ci-token$/.exec(pathname);

  if (tokenMatch) {
    answerCiToken(state, tokenMatch[1], res);

    return;
  }

  res.writeHead(404).end();
}

function answerReconcile(
  repos: RepoRow[],
  repoName: string,
  res: MockHttpResponse,
): void {
  const repo = repos.find((entry) => entry.full_name === repoName);

  if (!repo) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));

    return;
  }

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

function answerCiToken(
  state: LoreApiState,
  repoName: string,
  res: MockHttpResponse,
): void {
  const forced = state.mintFailure.get(repoName);

  if (forced) {
    res.writeHead(forced.status, { "content-type": "application/json" });
    res.end(JSON.stringify(forced.body));

    return;
  }

  state.mintSequence += 1;
  res.writeHead(201, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      token: `lore_ci_tok_${state.mintSequence}`,
      ci_auth: "token",
    }),
  );
}

async function installGithubStub(initial: Record<string, RepoGithubState>) {
  const sodium = await loadSodium();
  const keypair = sodium.crypto_box_keypair();
  const publicKey = sodium.to_base64(
    keypair.publicKey,
    sodium.base64_variants.ORIGINAL,
  );
  const repos = new Map(Object.entries(initial));

  globalThis.fetch = async (input, init) => {
    const req = await readFetchRequest(input, init);
    const url = new URL(req.url);

    if (url.hostname !== "api.github.com") {
      return ORIGINAL_FETCH(input, init);
    }

    return routeGithubRequest(
      repos,
      {
        method: req.method,
        pathname: decodeURIComponent(url.pathname),
        searchParams: url.searchParams,
        bodyText: req.bodyText,
      },
      publicKey,
    );
  };

  return { repos };
}

async function loadSodium(): Promise<SodiumBox> {
  const spec = "libsodium-wrappers";
  const sodium = ((await import(spec)) as { default: SodiumBox }).default;

  await sodium.ready;

  return sodium;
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
  publicKey: string,
): Response {
  const repoMatch = /^\/repos\/([^/]+\/[^/]+)(?:\/(.*))?$/.exec(req.pathname);

  if (!repoMatch) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  const state = repos.get(repoMatch[1]);

  if (!state) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  return dispatchRepoSubpath(state, repoMatch[2] ?? "", req, publicKey);
}

function dispatchRepoSubpath(
  state: RepoGithubState,
  subpath: string,
  req: GithubRequest,
  publicKey: string,
): Response {
  if (subpath.startsWith("actions/secrets")) {
    return handleSecretsSubpath(state, subpath, req, publicKey);
  }

  return (
    handleRepoRootRequest(state, subpath, req) ??
    handleGitSubpath(state, subpath, req) ??
    handleContentSubpath(state, subpath, req) ??
    handlePullsSubpath(state, subpath, req) ??
    jsonResponse({ message: "Not Found" }, 404)
  );
}

function handleRepoRootRequest(
  state: RepoGithubState,
  subpath: string,
  req: GithubRequest,
): Response | null {
  return subpath === "" && req.method === "GET"
    ? jsonResponse({
        id: Number(state.row.github_id),
        name: state.row.name,
        full_name: state.row.full_name,
        default_branch: state.row.default_branch,
        owner: { id: Number(state.row.owner_id), login: state.row.owner },
      })
    : null;
}

function handleSecretsSubpath(
  state: RepoGithubState,
  subpath: string,
  req: GithubRequest,
  publicKey: string,
): Response {
  if (subpath === "actions/secrets/public-key" && req.method === "GET") {
    return jsonResponse({ key_id: "key-1", key: publicKey });
  }

  return (
    handleSecretPut(state, subpath, req) ??
    jsonResponse({ message: "Not Found" }, 404)
  );
}

function handleSecretPut(
  state: RepoGithubState,
  subpath: string,
  req: GithubRequest,
): Response | null {
  if (!/^actions\/secrets\/[^/]+$/.test(subpath) || req.method !== "PUT") {
    return null;
  }

  return state.secretPutFailure
    ? jsonResponse(
        { message: state.secretPutFailure.message },
        state.secretPutFailure.status,
      )
    : new Response(null, { status: 204 });
}

function handleGitSubpath(
  state: RepoGithubState,
  subpath: string,
  req: GithubRequest,
): Response | null {
  const refMatch = /^git\/refs?\/heads\/(.+)$/.exec(subpath);

  if (refMatch) {
    return handleHeadRef(state, refMatch[1], req.method);
  }

  if (subpath === "git/refs" && req.method === "POST") {
    return createGitRef(state, req.bodyText);
  }

  return null;
}

function handleHeadRef(
  state: RepoGithubState,
  branchName: string,
  method: string,
): Response | null {
  if (method !== "GET") {
    return null;
  }

  const branch = state.branches.get(branchName);

  return branch
    ? jsonResponse({
        ref: `refs/heads/${branchName}`,
        object: { sha: branch.sha },
      })
    : jsonResponse({ message: "Not Found" }, 404);
}

function createGitRef(state: RepoGithubState, bodyText: string): Response {
  if (state.refCreateFailure) {
    return jsonResponse(
      { message: state.refCreateFailure.message },
      state.refCreateFailure.status,
    );
  }

  const body = JSON.parse(bodyText) as { ref: string; sha: string };
  const branchName = body.ref.replace(/^refs\/heads\//, "");

  state.branches.set(branchName, {
    sha: body.sha,
    files: new Map(state.branches.get(state.row.default_branch)?.files ?? []),
  });

  return jsonResponse({ ref: body.ref, object: { sha: body.sha } }, 201);
}

function handleContentSubpath(
  state: RepoGithubState,
  subpath: string,
  req: GithubRequest,
): Response | null {
  if (!subpath.startsWith("contents/")) {
    return null;
  }

  const filePath = subpath.slice("contents/".length);

  if (req.method === "GET") {
    return readBranchFile(state, filePath, req.searchParams.get("ref"));
  }

  if (req.method === "PUT") {
    return writeBranchFile(state, filePath, req.bodyText);
  }

  return null;
}

function readBranchFile(
  state: RepoGithubState,
  filePath: string,
  rawRef: string | null,
): Response {
  const ref = (rawRef ?? state.row.default_branch).replace(/^heads\//, "");
  const content = branchAt(state, ref)?.files.get(filePath);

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

function writeBranchFile(
  state: RepoGithubState,
  filePath: string,
  bodyText: string,
): Response {
  const payload = JSON.parse(bodyText) as { branch: string; content: string };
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

function handlePullsSubpath(
  state: RepoGithubState,
  subpath: string,
  req: GithubRequest,
): Response | null {
  if (subpath === "pulls" && req.method === "GET") {
    return listPullsResponse(state);
  }

  if (subpath === "pulls" && req.method === "POST") {
    return createPullResponse(state, req.bodyText);
  }

  return null;
}

function listPullsResponse(state: RepoGithubState): Response {
  if (state.pullsListFailure) {
    return jsonResponse(
      { message: state.pullsListFailure.message },
      state.pullsListFailure.status,
    );
  }

  return jsonResponse(
    state.pulls.map((pull) => octokitPull(state.row.full_name, pull)),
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
  const pull: PullRecord = {
    number: state.nextPrNumber++,
    title: payload.title,
    body: payload.body ?? "",
    headBranch: payload.head,
    headSha: state.branches.get(payload.head)?.sha ?? "sha-head",
    baseBranch: payload.base ?? state.row.default_branch,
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
    user: { login: "lore[bot]" },
    labels: [],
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

  return readUrlInit(String(input), init);
}

function readUrlInit(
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
