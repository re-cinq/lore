import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { LEGACY_TOKEN } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { sealSecret } from "../outbound/secret-cipher.js";
import { buildServer } from "./build-server.js";

const FIXED_NOW_ISO = "2026-11-26T10:00:00.000Z";
const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO);
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const FUTURE_EXPIRY = new Date(FIXED_NOW_MS + HOUR_MS).toISOString();
const SHORT_EXPIRY = new Date(FIXED_NOW_MS + 90_000).toISOString();
const PAST_EXPIRY = new Date(FIXED_NOW_MS - MINUTE_MS).toISOString();
const ENCRYPTION_KEY = "ab".repeat(32);
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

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

interface RevokeAttempt {
  url: string;
  method: string;
  token: string | null;
}

interface HarnessState {
  rows: StoredTokenEntry[];
  outcomesByToken: Record<string, RevokeOutcome>;
  defaultOutcome: RevokeOutcome;
  attempts: RevokeAttempt[];
}

describe("Revoking marked installation tokens at GitHub (FR-456, FR-457, FR-458, FR-459, FR-460)", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      now: FIXED_NOW_MS,
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
    delete process.env.FLOOR_API_URL;
    delete process.env.FLOOR_SERVICE_TOKEN;
    delete process.env.GITHUB_APP_ID;
    delete process.env.GITHUB_HOST;
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
  });

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-456" })(
    "decrypts each marked token with LORE_USER_TOKEN_ENCRYPTION_KEY, revokes it at GitHub via DELETE /installation/token with that token, moves confirmed rows to revoked and deletes their stored tokens while leaving active, minted, and revoked rows alone",
    async () => {
      const harness = createRevokeHarness({
        rows: [
          tokenEntry(
            "1",
            "marked",
            sealSecret("ghs_marked_1", ENCRYPTION_KEY),
            FUTURE_EXPIRY,
          ),
          tokenEntry(
            "2",
            "marked",
            sealSecret("ghs_marked_2", ENCRYPTION_KEY),
            FUTURE_EXPIRY,
          ),
          tokenEntry(
            "3",
            "handed_over",
            sealSecret("ghs_handed", ENCRYPTION_KEY),
            FUTURE_EXPIRY,
          ),
          tokenEntry(
            "4",
            "minted",
            sealSecret("ghs_minted", ENCRYPTION_KEY),
            FUTURE_EXPIRY,
          ),
          tokenEntry("5", "revoked", null, FUTURE_EXPIRY),
        ],
        defaultOutcome: { kind: "confirmed" },
      });

      try {
        await harness.server.start();
        await vi.advanceTimersByTimeAsync(MINUTE_MS);

        expect({
          revokedTokens: uniqueSortedTokens(harness.state.attempts),
          rows: summarizeRows(harness.state.rows),
        }).toEqual({
          revokedTokens: ["ghs_marked_1", "ghs_marked_2"],
          rows: {
            "1": { state: "revoked", tokenDeleted: true },
            "2": { state: "revoked", tokenDeleted: true },
            "3": { state: "handed_over", tokenDeleted: false },
            "4": { state: "minted", tokenDeleted: false },
            "5": { state: "revoked", tokenDeleted: true },
          },
        });
      } finally {
        await harness.server.stop();
      }
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-457" })(
    "retries an unconfirmed revocation on later passes until GitHub confirms it or the token's expiry has passed",
    async () => {
      const harness = createRevokeHarness({
        rows: [
          tokenEntry(
            "10",
            "marked",
            sealSecret("ghs_retry_confirm", ENCRYPTION_KEY),
            FUTURE_EXPIRY,
          ),
          tokenEntry(
            "11",
            "marked",
            sealSecret("ghs_retry_expire", ENCRYPTION_KEY),
            SHORT_EXPIRY,
          ),
        ],
        outcomesByToken: {
          ghs_retry_confirm: { kind: "http", status: 503 },
          ghs_retry_expire: { kind: "network-error" },
        },
        defaultOutcome: { kind: "confirmed" },
      });

      try {
        await harness.server.start();
        const afterFailure = await advanceMinuteSnapshot(harness.state);
        const afterRecovery = await advanceMinuteSnapshot(harness.state, {});
        const afterSettled = await advanceMinuteSnapshot(harness.state);

        expect({
          afterFailure,
          afterRecovery,
          afterSettled: { attemptedTokens: afterSettled.attemptedTokens },
        }).toEqual({
          afterFailure: {
            attemptedTokens: ["ghs_retry_confirm", "ghs_retry_expire"],
            rows: {
              "10": { state: "marked", tokenDeleted: false },
              "11": { state: "marked", tokenDeleted: false },
            },
          },
          afterRecovery: {
            attemptedTokens: ["ghs_retry_confirm"],
            rows: {
              "10": { state: "revoked", tokenDeleted: true },
              "11": { state: "expired", tokenDeleted: true },
            },
          },
          afterSettled: {
            attemptedTokens: [],
          },
        });
      } finally {
        await harness.server.stop();
      }
    },
    15_000,
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-459" })(
    "deletes the stored token of every row whose expiry has passed regardless of state without calling GitHub, while keeping already-revoked rows revoked",
    async () => {
      const harness = createRevokeHarness({
        rows: [
          tokenEntry(
            "20",
            "minted",
            sealSecret("ghs_exp_minted", ENCRYPTION_KEY),
            PAST_EXPIRY,
          ),
          tokenEntry(
            "21",
            "handed_over",
            sealSecret("ghs_exp_handed", ENCRYPTION_KEY),
            PAST_EXPIRY,
          ),
          tokenEntry(
            "22",
            "marked",
            sealSecret("ghs_exp_marked", ENCRYPTION_KEY),
            PAST_EXPIRY,
          ),
          tokenEntry("23", "revoked", null, PAST_EXPIRY),
          tokenEntry(
            "24",
            "handed_over",
            sealSecret("ghs_live_handed", ENCRYPTION_KEY),
            FUTURE_EXPIRY,
          ),
        ],
        defaultOutcome: { kind: "confirmed" },
      });

      try {
        await harness.server.start();
        await vi.advanceTimersByTimeAsync(MINUTE_MS);

        expect({
          attemptedTokens: uniqueSortedTokens(harness.state.attempts),
          rows: summarizeRows(harness.state.rows),
        }).toEqual({
          attemptedTokens: [],
          rows: {
            "20": { state: "expired", tokenDeleted: true },
            "21": { state: "expired", tokenDeleted: true },
            "22": { state: "expired", tokenDeleted: true },
            "23": { state: "revoked", tokenDeleted: true },
            "24": { state: "handed_over", tokenDeleted: false },
          },
        });
      } finally {
        await harness.server.stop();
      }
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-460" })(
    "resumes revoking marked tokens and expiring past-expiry rows from the database after lore-api restarts",
    async () => {
      const state: HarnessState = {
        rows: [
          tokenEntry(
            "30",
            "marked",
            sealSecret("ghs_restart_marked", ENCRYPTION_KEY),
            FUTURE_EXPIRY,
          ),
          tokenEntry(
            "31",
            "handed_over",
            sealSecret("ghs_restart_expires", ENCRYPTION_KEY),
            SHORT_EXPIRY,
          ),
        ],
        outcomesByToken: {
          ghs_restart_marked: { kind: "http", status: 503 },
        },
        defaultOutcome: { kind: "confirmed" },
        attempts: [],
      };

      globalThis.fetch = createGithubFetch(state);
      const firstServer = buildServer(() => createTokenPool(state));

      try {
        await firstServer.start();
        await vi.advanceTimersByTimeAsync(MINUTE_MS);
      } finally {
        await firstServer.stop();
      }

      const beforeRestart = {
        attemptedTokens: uniqueSortedTokens(state.attempts),
        rows: summarizeRows(state.rows),
      };

      state.attempts = [];
      state.outcomesByToken = {};
      const secondServer = buildServer(() => createTokenPool(state));

      try {
        await secondServer.start();
        await vi.advanceTimersByTimeAsync(MINUTE_MS);
      } finally {
        await secondServer.stop();
      }

      const afterRestart = {
        attemptedTokens: uniqueSortedTokens(state.attempts),
        rows: summarizeRows(state.rows),
      };

      expect({ beforeRestart, afterRestart }).toEqual({
        beforeRestart: {
          attemptedTokens: ["ghs_restart_marked"],
          rows: {
            "30": { state: "marked", tokenDeleted: false },
            "31": { state: "handed_over", tokenDeleted: false },
          },
        },
        afterRestart: {
          attemptedTokens: ["ghs_restart_marked"],
          rows: {
            "30": { state: "revoked", tokenDeleted: true },
            "31": { state: "expired", tokenDeleted: true },
          },
        },
      });
    },
    15_000,
  );
});

async function advanceMinuteSnapshot(
  state: HarnessState,
  outcomesByToken?: Record<string, RevokeOutcome>,
) {
  if (outcomesByToken !== undefined) {
    state.outcomesByToken = outcomesByToken;
  }
  state.attempts = [];
  await vi.advanceTimersByTimeAsync(MINUTE_MS);

  return {
    attemptedTokens: uniqueSortedTokens(state.attempts),
    rows: summarizeRows(state.rows),
  };
}

function tokenEntry(
  id: string,
  state: TokenState,
  encryptedToken: string | null,
  expiresAt: string,
): StoredTokenEntry {
  return {
    id,
    run_id: `run-${id}`,
    visit_id: `visit-${id}`,
    encrypted_token: encryptedToken,
    expires_at: expiresAt,
    state,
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
      tokenDeleted: isTokenDeleted(row.encrypted_token),
    };
  }

  return summary;
}

function isTokenDeleted(stored: string | null): boolean {
  return stored === null || stored === "";
}

function uniqueSortedTokens(attempts: RevokeAttempt[]): string[] {
  return [
    ...new Set(
      attempts
        .map((attempt) => attempt.token)
        .filter((token): token is string => token !== null),
    ),
  ].sort();
}

function createRevokeHarness(options: {
  rows: StoredTokenEntry[];
  outcomesByToken?: Record<string, RevokeOutcome>;
  defaultOutcome: RevokeOutcome;
}) {
  const state: HarnessState = {
    rows: options.rows,
    outcomesByToken: options.outcomesByToken ?? {},
    defaultOutcome: options.defaultOutcome,
    attempts: [],
  };

  globalThis.fetch = createGithubFetch(state);
  const server = buildServer(() => createTokenPool(state));

  return { server, state };
}

function createTokenPool(state: HarnessState): Pool {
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

  if (!/run_installation_tokens/i.test(sql)) {
    return { rows: [], rowCount: 0 };
  }

  if (/^\s*UPDATE\b/i.test(sql)) {
    return executeTokenUpdate(state, sql, params);
  }

  return executeTokenSelect(state, sql, params);
}

function executeTokenSelect(
  state: HarnessState,
  sql: string,
  params: unknown[],
) {
  const matched = filterTokenRows(state.rows, sql, params);

  if (/\bSELECT\s+DISTINCT\s+run_id\b/i.test(sql)) {
    const distinctRunIds = [...new Set(matched.map((row) => row.run_id))];

    return {
      rows: distinctRunIds.map((runId) => ({
        run_id: runId,
        runId,
      })),
      rowCount: distinctRunIds.length,
    };
  }

  return {
    rows: matched.map(projectTokenRow),
    rowCount: matched.length,
  };
}

function executeTokenUpdate(
  state: HarnessState,
  sql: string,
  params: unknown[],
) {
  const assignments = extractAssignments(sql, params);
  const matched = new Set(
    filterTokenRows(state.rows, sql, params).map((row) => row.id),
  );
  const updated: StoredTokenEntry[] = [];

  for (const row of state.rows) {
    if (matched.has(row.id)) {
      applyAssignments(row, assignments);
      updated.push(row);
    }
  }

  return {
    rows: /\bRETURNING\b/i.test(sql) ? updated.map(projectTokenRow) : [],
    rowCount: updated.length,
  };
}

function extractAssignments(
  sql: string,
  params: unknown[],
): { state?: TokenState; encryptedToken?: string | null } {
  const setMatch = /\bSET\b([\s\S]*?)(?:\bWHERE\b|\bRETURNING\b|$)/i.exec(sql);

  if (!setMatch) {
    return {};
  }

  const assignments: { state?: TokenState; encryptedToken?: string | null } =
    {};

  for (const part of setMatch[1].split(",")) {
    const pair = /^\s*([a-z0-9_]+)\s*=\s*([\s\S]+?)\s*$/i.exec(part);

    if (pair) {
      assignColumn(assignments, pair[1].toLowerCase(), pair[2], params);
    }
  }

  return assignments;
}

function assignColumn(
  assignments: { state?: TokenState; encryptedToken?: string | null },
  column: string,
  expr: string,
  params: unknown[],
): void {
  if (column === "state") {
    assignments.state = evalScalar(expr, params) as TokenState;

    return;
  }

  if (column === "encrypted_token") {
    const resolved = evalScalar(expr, params);

    assignments.encryptedToken = resolved === null ? null : String(resolved);
  }
}

function applyAssignments(
  row: StoredTokenEntry,
  assignments: { state?: TokenState; encryptedToken?: string | null },
): void {
  if (assignments.state !== undefined) {
    row.state = assignments.state;
  }

  if (assignments.encryptedToken !== undefined) {
    row.encrypted_token = assignments.encryptedToken;
  }
}

function filterTokenRows(
  rows: StoredTokenEntry[],
  sql: string,
  params: unknown[],
): StoredTokenEntry[] {
  const whereMatch =
    /\bWHERE\b([\s\S]*?)(?:\bORDER\b|\bLIMIT\b|\bFOR\b|\bRETURNING\b|$)/i.exec(
      sql,
    );

  if (!whereMatch) {
    return rows;
  }

  const predicate = whereMatch[1].trim();

  return rows.filter((row) => rowMatchesPredicate(row, predicate, params));
}

function rowMatchesPredicate(
  row: StoredTokenEntry,
  predicate: string,
  params: unknown[],
): boolean {
  const trimmed = stripOuterParens(predicate);
  const orParts = splitTopLevel(trimmed, "OR");

  if (orParts.length > 1) {
    return orParts.some((part) => rowMatchesPredicate(row, part, params));
  }

  const andParts = splitTopLevel(trimmed, "AND");

  if (andParts.length > 1) {
    return andParts.every((part) => rowMatchesPredicate(row, part, params));
  }

  return rowMatchesClause(row, trimmed, params);
}

function stripOuterParens(expr: string): string {
  let current = expr.trim();

  while (
    current.startsWith("(") &&
    current.endsWith(")") &&
    parensWrapWhole(current)
  ) {
    current = current.slice(1, -1).trim();
  }

  return current;
}

function parensWrapWhole(expr: string): boolean {
  let depth = 0;

  for (let index = 0; index < expr.length - 1; index += 1) {
    depth += parenDelta(expr[index]);

    if (depth === 0) {
      return false;
    }
  }

  return true;
}

function splitTopLevel(expr: string, keyword: "AND" | "OR"): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  const pattern = new RegExp(`\\b${keyword}\\b`, "gi");

  for (let index = 0; index < expr.length; index += 1) {
    depth += parenDelta(expr[index]);
    const matchedLength =
      depth === 0 ? keywordLengthAt(expr, pattern, index) : 0;

    if (matchedLength > 0) {
      parts.push(expr.slice(start, index).trim());
      start = index + matchedLength;
      index = start - 1;
    }
  }

  parts.push(expr.slice(start).trim());

  return parts.filter(Boolean);
}

function parenDelta(char: string): number {
  if (char === "(") {
    return 1;
  }

  return char === ")" ? -1 : 0;
}

function keywordLengthAt(expr: string, pattern: RegExp, index: number): number {
  pattern.lastIndex = index;
  const match = pattern.exec(expr);

  return match && match.index === index ? match[0].length : 0;
}

function rowMatchesClause(
  row: StoredTokenEntry,
  clause: string,
  params: unknown[],
): boolean {
  if (/expires_at\s*[<>]=?/i.test(clause)) {
    return matchesExpiryComparison(row, clause, params);
  }

  if (/\bIS\s+(?:NOT\s+)?NULL\b/i.test(clause)) {
    return matchesNullCheck(row, clause);
  }

  if (/\bNOT\s+IN\b|!=\s*ALL\b/i.test(clause)) {
    return !matchesSetMembership(row, clause, params);
  }

  if (/\bIN\b|=\s*ANY\b/i.test(clause)) {
    return matchesSetMembership(row, clause, params);
  }

  return matchesColumnComparison(row, clause, params);
}

function matchesExpiryComparison(
  row: StoredTokenEntry,
  clause: string,
  params: unknown[],
): boolean {
  const operatorMatch = /(<=|>=|<|>)/.exec(clause);

  if (!operatorMatch) {
    return true;
  }
  const operator = operatorMatch[1];
  const rhs = clause.slice(operatorMatch.index + operator.length).trim();
  const thresholdMs = evalTimeMs(rhs, params);
  const rowMs = Date.parse(row.expires_at);

  return compareNumbers(rowMs, operator, thresholdMs);
}

function compareNumbers(
  left: number,
  operator: string,
  right: number,
): boolean {
  if (operator === ">") {
    return left > right;
  }

  if (operator === ">=") {
    return left >= right;
  }

  if (operator === "<") {
    return left < right;
  }

  return left <= right;
}

function matchesNullCheck(row: StoredTokenEntry, clause: string): boolean {
  const match = /^\s*([a-z0-9_.]+)\s+IS\s+(NOT\s+)?NULL\s*$/i.exec(clause);

  if (!match) {
    return true;
  }
  const col = match[1].split(".").at(-1) ?? "";
  const value = row[col as keyof StoredTokenEntry];
  const expectPresent = Boolean(match[2]);

  return expectPresent ? value !== null : value === null;
}

function matchesSetMembership(
  row: StoredTokenEntry,
  clause: string,
  params: unknown[],
): boolean {
  const colMatch = /^\s*(?:NOT\s*\()?\s*([a-z0-9_.]+)/i.exec(clause);
  const col = colMatch?.[1].split(".").at(-1) ?? "";
  const listMatch =
    /\(([^)]+)\)\s*\)?$/.exec(clause) ??
    /(?:ANY|ALL)\s*\((\$\d+)(?:::[a-z0-9_[\] ]+)?\)/i.exec(clause);

  if (!listMatch) {
    return false;
  }
  const value = String(row[col as keyof StoredTokenEntry]);
  const raw = listMatch[1].trim();
  const candidates = raw.startsWith("$")
    ? (evalScalar(raw, params) as unknown[]).map(String)
    : raw.split(",").map((entry) => String(evalScalar(entry, params)));

  return candidates.includes(value);
}

function matchesColumnComparison(
  row: StoredTokenEntry,
  clause: string,
  params: unknown[],
): boolean {
  const match = /^\s*([a-z0-9_.]+)\s*(=|!=|<>)\s*([\s\S]+?)\s*$/i.exec(clause);

  if (!match) {
    return true;
  }
  const col = match[1].split(".").at(-1) ?? "";
  const expected = evalScalar(match[3], params);
  const actual = row[col as keyof StoredTokenEntry];

  if (expected === null) {
    return match[2] === "=" ? actual === null : actual !== null;
  }

  return match[2] === "="
    ? String(actual) === String(expected)
    : String(actual) !== String(expected);
}

function evalScalar(expr: string, params: unknown[]): unknown {
  const normalized = expr.trim();

  if (/^NULL$/i.test(normalized)) {
    return null;
  }
  const paramMatch = /^\$(\d+)(?:::[a-z0-9_[\] ]+)?$/i.exec(normalized);

  if (paramMatch) {
    return params[Number(paramMatch[1]) - 1];
  }
  const literalMatch = /^'([^']*)'(?:::[a-z0-9_ ]+)?$/i.exec(normalized);

  return literalMatch ? literalMatch[1] : normalized;
}

function evalTimeMs(expr: string, params: unknown[]): number {
  const resolved = evalScalar(expr, params);

  if (resolved instanceof Date) {
    return resolved.getTime();
  }

  if (typeof resolved === "string" && /^now\(\)$/i.test(resolved.trim())) {
    return Date.now();
  }

  return Date.parse(String(resolved));
}

function projectTokenRow(row: StoredTokenEntry): Record<string, unknown> {
  return {
    ...row,
    runId: row.run_id,
    visitId: row.visit_id,
    encryptedToken: row.encrypted_token,
    expiresAt: new Date(row.expires_at),
    createdAt: new Date(row.created_at),
  };
}

function createGithubFetch(state: HarnessState): typeof fetch {
  return async (input, init) => {
    const req = readFetch(input, init);
    const url = new URL(req.url);

    if (
      url.origin === "https://api.github.com" &&
      url.pathname === "/installation/token" &&
      req.method === "DELETE"
    ) {
      return handleRevokeToken(req, state);
    }

    return new Response("not found", { status: 404 });
  };
}

function handleRevokeToken(
  req: { url: string; method: string; token: string | null },
  state: HarnessState,
): Response | Promise<Response> {
  state.attempts.push({ url: req.url, method: req.method, token: req.token });
  const outcome =
    (req.token ? state.outcomesByToken[req.token] : undefined) ??
    state.defaultOutcome;

  if (outcome.kind === "network-error") {
    return Promise.reject(new Error("ECONNREFUSED"));
  }

  if (outcome.kind === "http") {
    return new Response(JSON.stringify({ message: "upstream failure" }), {
      status: outcome.status,
      headers: { "content-type": "application/json" },
    });
  }

  return new Response(null, { status: 204 });
}

function readFetch(
  input: string | URL | Request,
  init: RequestInit = {},
): { url: string; method: string; token: string | null } {
  if (input instanceof Request) {
    return readRequestFetch(input, init);
  }

  return {
    url: String(input),
    method: (init.method ?? "GET").toUpperCase(),
    token: extractAuthToken(new Headers(init.headers).get("authorization")),
  };
}

function readRequestFetch(
  input: Request,
  init: RequestInit,
): { url: string; method: string; token: string | null } {
  return {
    url: input.url,
    method: (init.method ?? input.method).toUpperCase(),
    token: extractAuthToken(
      new Headers(init.headers ?? input.headers).get("authorization"),
    ),
  };
}

function extractAuthToken(authHeader: string | null): string | null {
  const match = /^(?:Bearer|token)\s+(.+)$/i.exec(authHeader ?? "");

  return match ? match[1].trim() : null;
}
