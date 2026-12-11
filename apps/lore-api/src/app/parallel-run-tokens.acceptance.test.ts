import { generateKeyPairSync } from "node:crypto";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY_TOKEN } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { sealSecret } from "../outbound/secret-cipher.js";
import { buildServer } from "./build-server.js";

const FIXED_NOW_ISO = "2026-11-26T10:00:00.000Z";
const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO);
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const FUTURE_EXPIRY = new Date(FIXED_NOW_MS + HOUR_MS).toISOString();
const FLOOR_TOKEN = "floor-shared-token";
const FLOOR_URL = "http://floor.test";
const ENCRYPTION_KEY = "ab".repeat(32);
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();

type TokenState = "minted" | "handed_over" | "marked" | "revoked" | "expired";

type RevokeOutcome =
  | { kind: "confirmed" }
  | { kind: "http"; status: number }
  | { kind: "network-error" };

interface StoredTokenEntry {
  id: string;
  run_id: string;
  visit_id: string | null;
  encrypted_token: string | null;
  expires_at: string;
  state: TokenState;
  created_at: string;
}

interface FloorRunState {
  finishedAt: string | null;
  outcome: string | null;
}

interface HarnessState {
  rows: StoredTokenEntry[];
  nextRowId: number;
  mintCounter: number;
  activeTokens: Set<string>;
  revokedTokens: Set<string>;
  runsById: Record<string, FloorRunState>;
  visitsById: Record<string, string>;
  outcomesByToken: Record<string, RevokeOutcome>;
  attempts: string[];
}

describe("Parallel run installation tokens and revocation failure handling", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      now: FIXED_NOW_MS,
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
    process.env.FLOOR_API_URL = FLOOR_URL;
    process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
    process.env.FLOOR_GIT_CREDENTIAL_TOKEN = FLOOR_TOKEN;
    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
    process.env.GITHUB_APP_INSTALLATION_ID = "42";
    delete process.env.GITHUB_HOST;
    delete process.env.GITHUB_ORGS;
    delete process.env.GITHUB_ORG;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.fetch = ORIGINAL_FETCH;
    restoreEnv();
  });

  it("ends one of two parallel runs on the same repository and leaves the other run's token accepted at GitHub", async () => {
    const harness = createHarness({
      rows: [],
      runsById: {
        "run-1": { finishedAt: null, outcome: null },
        "run-2": { finishedAt: null, outcome: null },
      },
      visitsById: {
        "visit-1": "run-1",
        "visit-2": "run-2",
      },
    });

    await harness.server.start();

    try {
      const [cred1, cred2] = await Promise.all([
        requestCredential(harness.server, "run-1", "visit-1"),
        requestCredential(harness.server, "run-2", "visit-2"),
      ]);
      const token1 = parsePassword(cred1.payload);
      const token2 = parsePassword(cred2.payload);

      harness.state.runsById["run-1"] = {
        finishedAt: "2026-11-26T10:05:00.000Z",
        outcome: "finished",
      };
      await vi.advanceTimersByTimeAsync(MINUTE_MS);
      await vi.advanceTimersByTimeAsync(MINUTE_MS);

      const run1Check = await checkGithubRepoAccess(token1);
      const run2Check = await checkGithubRepoAccess(token2);

      expect({
        cred1Status: cred1.statusCode,
        cred2Status: cred2.statusCode,
        distinctTokens: token1 !== token2,
        run1TokenStatus: run1Check.status,
        run2TokenStatus: run2Check.status,
      }).toEqual({
        cred1Status: 200,
        cred2Status: 200,
        distinctTokens: true,
        run1TokenStatus: 401,
        run2TokenStatus: 200,
      });
    } finally {
      await harness.server.stop();
    }
  });

  it("settles a marked row as revoked with its stored token cleared when GitHub answers 401, and makes no second attempt on the next pass", async () => {
    delete process.env.GITHUB_APP_ID;
    const harness = createHarness({
      rows: [
        markedTokenEntry(
          "1",
          "run-1",
          sealSecret("ghs_already_revoked", ENCRYPTION_KEY),
          FUTURE_EXPIRY,
        ),
      ],
      outcomesByToken: {
        ghs_already_revoked: { kind: "http", status: 401 },
      },
    });

    await harness.server.start();

    try {
      await vi.advanceTimersByTimeAsync(MINUTE_MS);
      const pass1Attempts = [...harness.state.attempts];
      const afterPass1Rows = summarizeRows(harness.state.rows);

      harness.state.attempts.length = 0;
      await vi.advanceTimersByTimeAsync(MINUTE_MS);
      const pass2Attempts = [...harness.state.attempts];

      expect({
        pass1Attempts,
        pass2Attempts,
        afterPass1Rows,
      }).toEqual({
        pass1Attempts: ["ghs_already_revoked"],
        pass2Attempts: [],
        afterPass1Rows: {
          "1": { state: "revoked", tokenDeleted: true },
        },
      });
    } finally {
      await harness.server.stop();
    }
  });

  it("leaves a marked row for the next pass on a 5xx or network error and logs one line per failure naming the row and status without a stack trace", async () => {
    delete process.env.GITHUB_APP_ID;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const harness = createHarness({
      rows: [
        markedTokenEntry(
          "10",
          "run-10",
          sealSecret("ghs_503", ENCRYPTION_KEY),
          FUTURE_EXPIRY,
        ),
        markedTokenEntry(
          "11",
          "run-11",
          sealSecret("ghs_net", ENCRYPTION_KEY),
          FUTURE_EXPIRY,
        ),
      ],
      outcomesByToken: {
        ghs_503: { kind: "http", status: 503 },
        ghs_net: { kind: "network-error" },
      },
    });

    await harness.server.start();

    try {
      await vi.advanceTimersByTimeAsync(MINUTE_MS);
      const logs = warn.mock.calls.map(summarizeWarnCall);

      expect({
        rows: summarizeRows(harness.state.rows),
        callCount: logs.length,
        row10Logged: isSingleLineRowLog(logs[0], "10", /\b503\b/),
        row11Logged: isSingleLineRowLog(
          logs[1],
          "11",
          /\b500\b|ECONNREFUSED|Error/i,
        ),
      }).toEqual({
        rows: {
          "10": { state: "marked", tokenDeleted: false },
          "11": { state: "marked", tokenDeleted: false },
        },
        callCount: 2,
        row10Logged: true,
        row11Logged: true,
      });
    } finally {
      await harness.server.stop();
    }
  });
});

function markedTokenEntry(
  id: string,
  runId: string,
  encryptedToken: string,
  expiresAt: string,
): StoredTokenEntry {
  return {
    id,
    run_id: runId,
    visit_id: `visit-${id}`,
    encrypted_token: encryptedToken,
    expires_at: expiresAt,
    state: "marked",
    created_at: FIXED_NOW_ISO,
  };
}

function summarizeRows(
  rows: StoredTokenEntry[],
): Record<string, { state: TokenState; tokenDeleted: boolean }> {
  const summary: Record<string, { state: TokenState; tokenDeleted: boolean }> =
    {};

  for (const row of rows) {
    summary[row.id] = {
      state: row.state,
      tokenDeleted: row.encrypted_token === null,
    };
  }

  return summary;
}

function summarizeWarnCall(args: unknown[]): {
  hasErrorArg: boolean;
  singleLine: boolean;
  text: string;
} {
  const hasErrorArg = args.some((arg) => arg instanceof Error);
  const text = args.map(String).join(" ");
  const singleLine = !text.includes("\n") && !/\bat\s+\S+/.test(text);

  return { hasErrorArg, singleLine, text };
}

function isSingleLineRowLog(
  entry:
    { hasErrorArg: boolean; singleLine: boolean; text: string } | undefined,
  rowId: string,
  statusPattern: RegExp,
): boolean {
  if (!entry || entry.hasErrorArg || !entry.singleLine) {
    return false;
  }

  return entry.text.includes(rowId) && statusPattern.test(entry.text);
}

async function requestCredential(
  server: ReturnType<typeof buildServer>,
  runId: string,
  visitId: string,
) {
  return server.inject({
    method: "POST",
    url: "/api/floor/git-credential",
    headers: { authorization: `Bearer ${FLOOR_TOKEN}` },
    payload: {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId,
      visitId,
    },
  });
}

function parsePassword(payload: string): string {
  const body = JSON.parse(payload) as { password?: string };

  return String(body.password ?? "");
}

async function checkGithubRepoAccess(token: string): Promise<Response> {
  return fetch("https://api.github.com/repos/acme/app", {
    headers: { authorization: `token ${token}` },
    signal: AbortSignal.timeout(5_000),
  });
}

function restoreEnv(): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) {
      delete process.env[key];
    }
  }

  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    process.env[key] = value;
  }
}

function createHarness(seed: {
  rows: StoredTokenEntry[];
  runsById?: Record<string, FloorRunState>;
  visitsById?: Record<string, string>;
  outcomesByToken?: Record<string, RevokeOutcome>;
}) {
  const state: HarnessState = {
    rows: seed.rows.map((row) => ({ ...row })),
    nextRowId: seed.rows.length + 1,
    mintCounter: 0,
    activeTokens: new Set<string>(),
    revokedTokens: new Set<string>(),
    runsById: { ...(seed.runsById ?? {}) },
    visitsById: { ...(seed.visitsById ?? {}) },
    outcomesByToken: { ...(seed.outcomesByToken ?? {}) },
    attempts: [],
  };
  const pool = createPool(state);

  globalThis.fetch = createFetch(state);
  const server = buildServer(() => pool);

  return { server, state };
}

function createPool(state: HarnessState): Pool {
  let txSnapshot: StoredTokenEntry[] | null = null;
  const query = async (sql: string, params: unknown[] = []) => {
    const trimmed = sql.trim().toUpperCase();

    if (trimmed === "BEGIN") {
      txSnapshot = state.rows.map((row) => ({ ...row }));

      return { rows: [], rowCount: 0 };
    }

    if (trimmed === "COMMIT") {
      txSnapshot = null;

      return { rows: [], rowCount: 0 };
    }

    if (trimmed === "ROLLBACK") {
      state.rows = txSnapshot ?? state.rows;
      txSnapshot = null;

      return { rows: [], rowCount: 0 };
    }

    return executeSql(state, sql, params);
  };

  return {
    query,
    connect: async () => ({ query, release: () => {} }),
    end: async () => {},
  } as unknown as Pool;
}

function executeSql(state: HarnessState, sql: string, params: unknown[]) {
  if (/information_schema\.tables/i.test(sql)) {
    return {
      rows: [{ table_schema: "lore", table_name: "run_installation_tokens" }],
      rowCount: 1,
    };
  }

  if (sql.includes("lore.github_installations")) {
    return queryInstallation();
  }

  if (sql.includes("lore.run_starts")) {
    return queryRunStart(state, params);
  }

  if (sql.includes("lore.repos")) {
    return queryRepo(params);
  }

  if (/run_installation_tokens/i.test(sql)) {
    return executeTokenSql(state, sql, params);
  }

  return { rows: [], rowCount: 0 };
}

function queryInstallation() {
  return {
    rows: [
      {
        installation_id: "42",
        account_login: "acme",
        account_type: "Organization",
        repository_selection: "all",
        suspended_at: null,
        installed_at: FIXED_NOW_ISO,
        updated_at: FIXED_NOW_ISO,
      },
    ],
    rowCount: 1,
  };
}

function queryRunStart(state: HarnessState, params: unknown[]) {
  const runId = String(params[0] ?? "");

  if (!(runId in state.runsById)) {
    return { rows: [], rowCount: 0 };
  }

  return {
    rows: [
      {
        run_id: runId,
        start_kind: "schedule",
        actor_github_id: null,
        github_repo_id: "2002",
        created_at: FIXED_NOW_ISO,
      },
    ],
    rowCount: 1,
  };
}

function queryRepo(params: unknown[]) {
  if (String(params[0] ?? "").toLowerCase() !== "acme/app") {
    return { rows: [], rowCount: 0 };
  }

  return {
    rows: [{ found: 1, github_id: "2002", id_count: 1, settings: null }],
    rowCount: 1,
  };
}

function executeTokenSql(state: HarnessState, sql: string, params: unknown[]) {
  if (/^\s*INSERT\b/i.test(sql)) {
    return executeTokenInsert(state, params);
  }

  if (/^\s*UPDATE\b/i.test(sql)) {
    return executeTokenUpdate(state, sql, params);
  }

  return executeTokenSelect(state, sql);
}

function executeTokenInsert(state: HarnessState, params: unknown[]) {
  const id = String(state.nextRowId++);
  const expiresAt =
    params[3] instanceof Date
      ? params[3].toISOString()
      : String(params[3] ?? FUTURE_EXPIRY);
  const entry: StoredTokenEntry = {
    id,
    run_id: String(params[0] ?? ""),
    visit_id: params[1] === null ? null : String(params[1]),
    encrypted_token: String(params[2] ?? ""),
    expires_at: expiresAt,
    state: "minted",
    created_at: FIXED_NOW_ISO,
  };

  state.rows.push(entry);

  return { rows: [{ id }], rowCount: 1 };
}

function executeTokenUpdate(
  state: HarnessState,
  sql: string,
  params: unknown[],
) {
  if (/SET\s+state\s*=\s*\$2\b/i.test(sql)) {
    return settleTokenHandover(
      state,
      String(params[0]),
      params[1] as TokenState,
    );
  }

  if (/SET\s+state\s*=\s*'marked'/i.test(sql)) {
    return markRunRows(state, String(params[0]));
  }

  if (/SET\s+state\s*=\s*'expired'/i.test(sql)) {
    return expirePastRows(state);
  }

  if (/SET\s+state\s*=\s*'revoked'/i.test(sql)) {
    return revokeTokenRow(state, String(params[0]));
  }

  return { rows: [], rowCount: 0 };
}

function settleTokenHandover(
  state: HarnessState,
  id: string,
  nextState: TokenState,
) {
  const updated: Array<{ id: string }> = [];

  for (const row of state.rows) {
    if (row.id === id && row.state === "minted") {
      row.state = nextState;
      updated.push({ id: row.id });
    }
  }

  return { rows: updated, rowCount: updated.length };
}

function markRunRows(state: HarnessState, runId: string) {
  const now = Date.now();
  const updated: Array<{ id: string }> = [];

  for (const row of state.rows) {
    const isLive = row.state === "minted" || row.state === "handed_over";

    if (row.run_id === runId && isLive && Date.parse(row.expires_at) > now) {
      row.state = "marked";
      updated.push({ id: row.id });
    }
  }

  return { rows: updated, rowCount: updated.length };
}

function expirePastRows(state: HarnessState) {
  const now = Date.now();
  const expired: Array<{ id: string }> = [];

  for (const row of state.rows) {
    const expirable =
      row.state === "minted" ||
      row.state === "handed_over" ||
      row.state === "marked";

    if (expirable && Date.parse(row.expires_at) <= now) {
      row.state = "expired";
      row.encrypted_token = null;
      expired.push({ id: row.id });
    }
  }

  return { rows: expired, rowCount: expired.length };
}

function revokeTokenRow(state: HarnessState, id: string) {
  const updated: Array<{ id: string }> = [];

  for (const row of state.rows) {
    if (row.id === id && row.state === "marked") {
      row.state = "revoked";
      row.encrypted_token = null;
      updated.push({ id: row.id });
    }
  }

  return { rows: updated, rowCount: updated.length };
}

function executeTokenSelect(state: HarnessState, sql: string) {
  const now = Date.now();

  if (/SELECT\s+DISTINCT\s+run_id/i.test(sql)) {
    return selectDistinctLiveRuns(state, now);
  }

  const marked = state.rows
    .filter(
      (row) =>
        row.state === "marked" &&
        row.encrypted_token !== null &&
        Date.parse(row.expires_at) > now,
    )
    .sort((left, right) => Number(left.id) - Number(right.id));

  return { rows: marked, rowCount: marked.length };
}

function selectDistinctLiveRuns(state: HarnessState, now: number) {
  const seen = new Set<string>();

  for (const row of state.rows) {
    const isLive = row.state === "minted" || row.state === "handed_over";

    if (isLive && Date.parse(row.expires_at) > now) {
      seen.add(row.run_id);
    }
  }

  return {
    rows: [...seen].map((runId) => ({ run_id: runId })),
    rowCount: seen.size,
  };
}

interface ParsedRequest {
  url: URL;
  method: string;
  authToken: string | null;
  bodyText: string;
}

function createFetch(state: HarnessState): typeof fetch {
  return async (input, init) => {
    const req = await readRequest(input, init);

    if (req.url.origin === FLOOR_URL) {
      return handleFloorRequest(req.url, req.method, state);
    }

    if (req.url.hostname === "api.github.com") {
      return handleGithubRequest(req, state);
    }

    return jsonResponse({ message: "Not Found" }, 404);
  };
}

async function readRequest(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Promise<ParsedRequest> {
  const rawUrl = input instanceof Request ? input.url : String(input);
  const method = resolveMethod(input, init);
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  const bodyText = await readBodyText(input, init);

  return {
    url: new URL(rawUrl),
    method,
    authToken: extractAuthToken(headers.get("authorization")),
    bodyText,
  };
}

function resolveMethod(
  input: string | URL | Request,
  init: RequestInit | undefined,
): string {
  if (init?.method) {
    return init.method.toUpperCase();
  }

  return input instanceof Request ? input.method.toUpperCase() : "GET";
}

async function readBodyText(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Promise<string> {
  if (typeof init?.body === "string") {
    return init.body;
  }

  return input instanceof Request ? input.clone().text() : "";
}

function handleFloorRequest(
  url: URL,
  method: string,
  state: HarnessState,
): Response {
  if (method !== "GET") {
    return jsonResponse({ title: "Not Found", status: 404 }, 404);
  }

  const runMatch = /^\/assembly-runs\/([^/]+)$/.exec(url.pathname);

  if (runMatch) {
    return handleFloorRunGet(runMatch[1], state);
  }

  const visitMatch = /^\/station-runs\/([^/]+)$/.exec(url.pathname);

  if (visitMatch) {
    return handleFloorVisitGet(visitMatch[1], state);
  }

  return jsonResponse({ title: "Not Found", status: 404 }, 404);
}

function handleFloorRunGet(runId: string, state: HarnessState): Response {
  const run = state.runsById[runId];

  if (!run) {
    return jsonResponse({ title: "Not Found", status: 404 }, 404);
  }

  return jsonResponse({
    run: {
      id: runId,
      lineId: "code-review",
      lineHash: "h1",
      repo: "github.com/acme/app",
      subjectKey: null,
      startItems: {},
      outcome: run.outcome,
      reason: null,
      createdAt: FIXED_NOW_ISO,
      finishedAt: run.finishedAt,
    },
    bag: {},
  });
}

function handleFloorVisitGet(visitId: string, state: HarnessState): Response {
  const runId = state.visitsById[visitId];

  return runId
    ? jsonResponse({ id: visitId, runId, report: null })
    : jsonResponse({ title: "Not Found", status: 404 }, 404);
}

async function handleGithubRequest(
  req: ParsedRequest,
  state: HarnessState,
): Promise<Response> {
  const route = `${req.method} ${req.url.pathname}`;

  if (route === "POST /app/installations/42/access_tokens") {
    return handleGithubMint(req.bodyText, state);
  }

  if (route === "DELETE /installation/token") {
    return handleGithubRevoke(req.authToken, state);
  }

  if (route === "GET /repos/acme/app") {
    return handleGithubRepoGet(req.authToken, state);
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

async function handleGithubMint(
  bodyText: string,
  state: HarnessState,
): Promise<Response> {
  const parsed = bodyText
    ? (JSON.parse(bodyText) as { permissions?: Record<string, string> })
    : {};

  if (!parsed.permissions) {
    return jsonResponse(
      { token: "ghs_app_read_auth", expires_at: FUTURE_EXPIRY },
      201,
    );
  }
  await new Promise((resolve) => setTimeout(resolve, 25));
  const token = `ghs_mint_${++state.mintCounter}`;

  state.activeTokens.add(token);

  return jsonResponse({ token, expires_at: FUTURE_EXPIRY }, 201);
}

function handleGithubRepoGet(
  authToken: string | null,
  state: HarnessState,
): Response {
  const accepted =
    authToken === "ghs_app_read_auth" ||
    (authToken !== null && state.activeTokens.has(authToken));

  return accepted
    ? jsonResponse({
        id: 2002,
        name: "app",
        full_name: "acme/app",
        owner: { id: 2001, login: "acme" },
        default_branch: "main",
      })
    : jsonResponse({ message: "Bad credentials" }, 401);
}

function handleGithubRevoke(
  authToken: string | null,
  state: HarnessState,
): Promise<Response> {
  if (!authToken) {
    return Promise.resolve(jsonResponse({ message: "Bad credentials" }, 401));
  }

  state.attempts.push(authToken);
  const outcome = state.outcomesByToken[authToken];

  if (!outcome || outcome.kind === "confirmed") {
    return settleGithubRevoke(authToken, state);
  }

  if (outcome.kind === "network-error") {
    return Promise.reject(new Error("ECONNREFUSED"));
  }

  return Promise.resolve(
    jsonResponse({ message: `HTTP ${outcome.status}` }, outcome.status),
  );
}

function settleGithubRevoke(
  authToken: string,
  state: HarnessState,
): Promise<Response> {
  if (state.activeTokens.has(authToken)) {
    state.activeTokens.delete(authToken);
    state.revokedTokens.add(authToken);

    return Promise.resolve(new Response(null, { status: 204 }));
  }

  return Promise.resolve(jsonResponse({ message: "Bad credentials" }, 401));
}

function extractAuthToken(authHeader: string | null): string | null {
  const match = /^(?:Bearer|token)\s+(.+)$/i.exec(authHeader ?? "");

  return match ? match[1].trim() : null;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
