import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import {
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

const FIXED_NOW_ISO = "2026-11-26T10:00:00.000Z";
const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO);
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const FUTURE_EXPIRY = new Date(FIXED_NOW_MS + HOUR_MS).toISOString();
const PAST_EXPIRY = new Date(FIXED_NOW_MS - MINUTE_MS).toISOString();
const FLOOR_URL = "http://floor.test";
const FLOOR_SERVICE_TOKEN = "floor-service-token";
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

type TokenState = "minted" | "handed_over" | "marked" | "revoked" | "expired";

type FloorRunOutcome =
  | { kind: "run"; finishedAt: string | null; outcome: string | null }
  | { kind: "missing" }
  | { kind: "error" }
  | { kind: "network-error" };

interface StoredTokenEntry {
  id: string;
  run_id: string;
  visit_id: string | null;
  encrypted_token: string;
  expires_at: string;
  state: TokenState;
  created_at: string;
}

interface FloorGetRecord {
  runId: string;
  authHeader: string | null;
}

interface HarnessState {
  rows: StoredTokenEntry[];
  runsById: Record<string, FloorRunOutcome>;
  cancelErrorRuns: Set<string>;
  polledRuns: FloorGetRecord[];
}

describe("Marking installation tokens on run end and cancellation (FR-455, FR-479, FR-480, FR-481, FR-482)", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      now: FIXED_NOW_MS,
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    process.env.FLOOR_API_URL = FLOOR_URL;
    process.env.FLOOR_SERVICE_TOKEN = FLOOR_SERVICE_TOKEN;
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    delete process.env.GITHUB_APP_ID;
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
  });

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-455" })(
    "polls the floor at most once a minute for every run with an unrevoked, unexpired token and marks every row of ended or cancelled runs while leaving active, revoked, and expired rows alone",
    async () => {
      const harness = createMarkHarness({
        rows: [
          tokenEntry("1", "run-active", "handed_over", FUTURE_EXPIRY),
          tokenEntry("2", "run-ended", "handed_over", FUTURE_EXPIRY),
          tokenEntry("3", "run-ended", "handed_over", FUTURE_EXPIRY),
          tokenEntry("4", "run-ended", "revoked", FUTURE_EXPIRY),
          tokenEntry("5", "run-cancelled", "handed_over", FUTURE_EXPIRY),
          tokenEntry("6", "run-cancelled", "minted", FUTURE_EXPIRY),
          tokenEntry("7", "run-only-revoked", "revoked", FUTURE_EXPIRY),
          tokenEntry("8", "run-only-expired", "expired", PAST_EXPIRY),
          tokenEntry("9", "run-past-expiry", "handed_over", PAST_EXPIRY),
        ],
        runsById: {
          "run-active": { kind: "run", finishedAt: null, outcome: null },
          "run-ended": {
            kind: "run",
            finishedAt: "2026-11-26T10:00:30.000Z",
            outcome: "succeeded",
          },
          "run-cancelled": {
            kind: "run",
            finishedAt: "2026-11-26T10:00:40.000Z",
            outcome: "cancelled",
          },
        },
      });

      try {
        await harness.server.start();
        await vi.advanceTimersByTimeAsync(MINUTE_MS);

        expect({
          polledRunIds: uniqueSortedRunIds(harness.state.polledRuns),
          authHeaders: uniqueAuthHeaders(harness.state.polledRuns),
          statesByRun: statesByRun(harness.state.rows),
        }).toEqual({
          polledRunIds: ["run-active", "run-cancelled", "run-ended"],
          authHeaders: [`Bearer ${FLOOR_SERVICE_TOKEN}`],
          statesByRun: {
            "run-active": ["handed_over"],
            "run-ended": ["marked", "marked", "revoked"],
            "run-cancelled": ["marked", "marked"],
            "run-only-revoked": ["revoked"],
            "run-only-expired": ["expired"],
            "run-past-expiry": ["handed_over"],
          },
        });
      } finally {
        await harness.server.stop();
      }
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-480" })(
    "marks every unrevoked, unexpired row of a run the floor does not know",
    async () => {
      const harness = createMarkHarness({
        rows: [
          tokenEntry("10", "run-unknown", "handed_over", FUTURE_EXPIRY),
          tokenEntry("11", "run-unknown", "minted", FUTURE_EXPIRY),
          tokenEntry("12", "run-unknown", "revoked", FUTURE_EXPIRY),
        ],
        runsById: {
          "run-unknown": { kind: "missing" },
        },
      });

      try {
        await harness.server.start();
        await vi.advanceTimersByTimeAsync(MINUTE_MS);

        expect({
          polledRunIds: uniqueSortedRunIds(harness.state.polledRuns),
          statesByRun: statesByRun(harness.state.rows),
        }).toEqual({
          polledRunIds: ["run-unknown"],
          statesByRun: {
            "run-unknown": ["marked", "marked", "revoked"],
          },
        });
      } finally {
        await harness.server.stop();
      }
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-481" })(
    "marks nothing when the floor cannot be reached and asks again at its next pass",
    async () => {
      const harness = createMarkHarness({
        rows: [
          tokenEntry("20", "run-http-500", "handed_over", FUTURE_EXPIRY),
          tokenEntry("21", "run-network-down", "handed_over", FUTURE_EXPIRY),
        ],
        runsById: {
          "run-http-500": { kind: "error" },
          "run-network-down": { kind: "network-error" },
        },
      });

      try {
        await harness.server.start();
        await vi.advanceTimersByTimeAsync(MINUTE_MS);
        const afterOutage = {
          polledRunIds: uniqueSortedRunIds(harness.state.polledRuns),
          statesByRun: statesByRun(harness.state.rows),
        };

        harness.state.polledRuns = [];
        harness.state.runsById = {
          "run-http-500": {
            kind: "run",
            finishedAt: "2026-11-26T10:01:30.000Z",
            outcome: "succeeded",
          },
          "run-network-down": { kind: "missing" },
        };
        await vi.advanceTimersByTimeAsync(MINUTE_MS);
        const afterRecovery = {
          polledRunIds: uniqueSortedRunIds(harness.state.polledRuns),
          statesByRun: statesByRun(harness.state.rows),
        };

        expect({ afterOutage, afterRecovery }).toEqual({
          afterOutage: {
            polledRunIds: ["run-http-500", "run-network-down"],
            statesByRun: {
              "run-http-500": ["handed_over"],
              "run-network-down": ["handed_over"],
            },
          },
          afterRecovery: {
            polledRunIds: ["run-http-500", "run-network-down"],
            statesByRun: {
              "run-http-500": ["marked"],
              "run-network-down": ["marked"],
            },
          },
        });
      } finally {
        await harness.server.stop();
      }
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-482" })(
    "marks a run's unrevoked tokens on POST /api/assembly-runs/{id}/cancel as soon as the floor confirms cancellation without waiting for the worker",
    async () => {
      const harness = createMarkHarness({
        rows: [
          tokenEntry("30", "run-cancel-now", "handed_over", FUTURE_EXPIRY),
          tokenEntry("31", "run-cancel-now", "minted", FUTURE_EXPIRY),
          tokenEntry("32", "run-cancel-now", "revoked", FUTURE_EXPIRY),
          tokenEntry("33", "run-other-open", "handed_over", FUTURE_EXPIRY),
        ],
        runsById: {
          "run-cancel-now": { kind: "run", finishedAt: null, outcome: null },
          "run-other-open": { kind: "run", finishedAt: null, outcome: null },
        },
      });

      try {
        await harness.server.start();
        const response = await harness.server.inject({
          method: "POST",
          url: "/api/assembly-runs/run-cancel-now/cancel",
          headers: AUTH,
          payload: { requested_by: "alice" },
        });

        expect({
          status: response.statusCode,
          body: response.result,
          statesByRun: statesByRun(harness.state.rows),
        }).toEqual({
          status: 200,
          body: { cancelled: true, run_id: "run-cancel-now" },
          statesByRun: {
            "run-cancel-now": ["marked", "marked", "revoked"],
            "run-other-open": ["handed_over"],
          },
        });
      } finally {
        await harness.server.stop();
      }
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-482" })(
    "marks nothing on POST /api/assembly-runs/{id}/cancel when the caller is unauthenticated or the floor does not confirm cancellation",
    async () => {
      const harness = createMarkHarness({
        rows: [
          tokenEntry("40", "run-already-done", "handed_over", FUTURE_EXPIRY),
          tokenEntry("41", "run-cancel-err", "handed_over", FUTURE_EXPIRY),
        ],
        runsById: {
          "run-already-done": {
            kind: "run",
            finishedAt: "2026-11-26T09:50:00.000Z",
            outcome: "succeeded",
          },
          "run-cancel-err": { kind: "run", finishedAt: null, outcome: null },
        },
        cancelErrorRuns: new Set(["run-cancel-err"]),
      });

      try {
        await harness.server.start();
        const unauthenticated = await harness.server.inject({
          method: "POST",
          url: "/api/assembly-runs/run-cancel-err/cancel",
        });
        const finished = await harness.server.inject({
          method: "POST",
          url: "/api/assembly-runs/run-already-done/cancel",
          headers: AUTH,
        });
        const floorFailed = await harness.server.inject({
          method: "POST",
          url: "/api/assembly-runs/run-cancel-err/cancel",
          headers: AUTH,
        });

        expect({
          unauthenticated: unauthenticated.statusCode,
          finished: finished.statusCode,
          floorFailedIsError: floorFailed.statusCode >= 500,
          statesByRun: statesByRun(harness.state.rows),
        }).toEqual({
          unauthenticated: 401,
          finished: 409,
          floorFailedIsError: true,
          statesByRun: {
            "run-already-done": ["handed_over"],
            "run-cancel-err": ["handed_over"],
          },
        });
      } finally {
        await harness.server.stop();
      }
    },
  );

  it("refuses POST /api/assembly-runs/{id}/cancel with a made-up bearer token and marks nothing", async () => {
    const harness = createMarkHarness({
      rows: [tokenEntry("50", "run-forged", "handed_over", FUTURE_EXPIRY)],
      runsById: {
        "run-forged": { kind: "run", finishedAt: null, outcome: null },
      },
    });

    try {
      await harness.server.start();
      const forged = await harness.server.inject({
        method: "POST",
        url: "/api/assembly-runs/run-forged/cancel",
        headers: { authorization: "Bearer not-a-real-token" },
      });

      expect({
        status: forged.statusCode,
        statesByRun: statesByRun(harness.state.rows),
      }).toEqual({
        status: 401,
        statesByRun: { "run-forged": ["handed_over"] },
      });
      expect(harness.state.polledRuns).toEqual([]);
    } finally {
      await harness.server.stop();
    }
  });

  it("marks nothing on POST /api/assembly-runs/{id}/cancel for a malformed body, a run the floor does not have, or a floor read that fails", async () => {
    const harness = createMarkHarness({
      rows: [
        tokenEntry("60", "run-bad-body", "handed_over", FUTURE_EXPIRY),
        tokenEntry("61", "run-floor-unknown", "minted", FUTURE_EXPIRY),
        tokenEntry("62", "run-floor-down", "handed_over", FUTURE_EXPIRY),
      ],
      runsById: {
        "run-bad-body": { kind: "run", finishedAt: null, outcome: null },
        "run-floor-unknown": { kind: "missing" },
        "run-floor-down": { kind: "error" },
      },
    });

    try {
      await harness.server.start();
      const badBody = await harness.server.inject({
        method: "POST",
        url: "/api/assembly-runs/run-bad-body/cancel",
        headers: AUTH,
        payload: { requested_by: 42 },
      });
      const unknown = await harness.server.inject({
        method: "POST",
        url: "/api/assembly-runs/run-floor-unknown/cancel",
        headers: AUTH,
      });
      const floorDown = await harness.server.inject({
        method: "POST",
        url: "/api/assembly-runs/run-floor-down/cancel",
        headers: AUTH,
      });

      expect({
        badBody: badBody.statusCode,
        unknown: unknown.statusCode,
        floorDownIsError: floorDown.statusCode >= 500,
        statesByRun: statesByRun(harness.state.rows),
      }).toEqual({
        badBody: 400,
        unknown: 404,
        floorDownIsError: true,
        statesByRun: {
          "run-bad-body": ["handed_over"],
          "run-floor-unknown": ["minted"],
          "run-floor-down": ["handed_over"],
        },
      });
    } finally {
      await harness.server.stop();
    }
  });

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-455" })(
    "polls nothing and leaves tokens untouched when the floor is not configured or the database pool is unavailable",
    async () => {
      delete process.env.FLOOR_API_URL;
      const harness = createMarkHarness({
        rows: [tokenEntry("70", "run-ended", "handed_over", FUTURE_EXPIRY)],
        runsById: {
          "run-ended": {
            kind: "run",
            finishedAt: "2026-11-26T10:00:30.000Z",
            outcome: "succeeded",
          },
        },
      });

      try {
        await harness.server.start();
        await vi.advanceTimersByTimeAsync(MINUTE_MS);
      } finally {
        await harness.server.stop();
      }

      process.env.FLOOR_API_URL = FLOOR_URL;
      const emptyPoolServer = buildServer(() => null);

      try {
        await emptyPoolServer.start();
        await vi.advanceTimersByTimeAsync(MINUTE_MS);

        expect({
          polledRuns: harness.state.polledRuns,
          statesByRun: statesByRun(harness.state.rows),
        }).toEqual({
          polledRuns: [],
          statesByRun: { "run-ended": ["handed_over"] },
        });
      } finally {
        await emptyPoolServer.stop();
      }
    },
  );
});

function tokenEntry(
  id: string,
  runId: string,
  state: TokenState,
  expiresAt: string,
): StoredTokenEntry {
  return {
    id,
    run_id: runId,
    visit_id: `visit-${id}`,
    encrypted_token: `sealed-${id}`,
    expires_at: expiresAt,
    state,
    created_at: FIXED_NOW_ISO,
  };
}

function uniqueSortedRunIds(records: FloorGetRecord[]): string[] {
  return [...new Set(records.map((entry) => entry.runId))].sort();
}

function uniqueAuthHeaders(records: FloorGetRecord[]): Array<string | null> {
  return [...new Set(records.map((entry) => entry.authHeader))];
}

function statesByRun(rows: StoredTokenEntry[]): Record<string, TokenState[]> {
  const grouped: Record<string, TokenState[]> = {};

  for (const row of rows) {
    grouped[row.run_id] ??= [];
    grouped[row.run_id].push(row.state);
  }

  return grouped;
}

function createMarkHarness(seed: {
  rows: StoredTokenEntry[];
  runsById: Record<string, FloorRunOutcome>;
  cancelErrorRuns?: Set<string>;
}) {
  const state: HarnessState = {
    rows: seed.rows.map((row) => ({ ...row })),
    runsById: { ...seed.runsById },
    cancelErrorRuns: seed.cancelErrorRuns ?? new Set<string>(),
    polledRuns: [],
  };
  const pool = createTokenPool(state);

  globalThis.fetch = createFloorFetch(state);
  const server = buildServer(() => pool);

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
  const nextState = extractNextState(sql, params);
  const matched = new Set(
    filterTokenRows(state.rows, sql, params).map((row) => row.id),
  );
  const updated: StoredTokenEntry[] = [];

  for (const row of state.rows) {
    if (matched.has(row.id) && nextState) {
      row.state = nextState;
      updated.push(row);
    }
  }

  return {
    rows: /\bRETURNING\b/i.test(sql) ? updated.map(projectTokenRow) : [],
    rowCount: updated.length,
  };
}

function extractNextState(sql: string, params: unknown[]): TokenState | null {
  const match = /\bSET\s+state\s*=\s*([^\s,]+)/i.exec(sql);

  if (!match) {
    return null;
  }

  return evalScalar(match[1], params) as TokenState;
}

function filterTokenRows(
  rows: StoredTokenEntry[],
  sql: string,
  params: unknown[],
): StoredTokenEntry[] {
  const whereMatch =
    /\bWHERE\b([\s\S]*?)(?:\bORDER\b|\bLIMIT\b|\bRETURNING\b|$)/i.exec(sql);

  if (!whereMatch) {
    return rows;
  }

  const clauses = whereMatch[1]
    .split(/\bAND\b/i)
    .map((part) => part.trim())
    .filter(Boolean);

  return rows.filter((row) =>
    clauses.every((clause) => rowMatchesClause(row, clause, params)),
  );
}

function rowMatchesClause(
  row: StoredTokenEntry,
  clause: string,
  params: unknown[],
): boolean {
  if (/expires_at\s*>/i.test(clause)) {
    return matchesExpiryGreater(row, clause, params);
  }

  if (/\bNOT\s+IN\b/i.test(clause) || /!=\s*ALL\b/i.test(clause)) {
    return !matchesSetMembership(row, clause, params);
  }

  if (/\bIN\b/i.test(clause) || /=\s*ANY\b/i.test(clause)) {
    return matchesSetMembership(row, clause, params);
  }

  return matchesColumnComparison(row, clause, params);
}

function matchesExpiryGreater(
  row: StoredTokenEntry,
  clause: string,
  params: unknown[],
): boolean {
  const rhs = clause.split(/>=?/)[1]?.trim() ?? "NOW()";
  const thresholdMs = evalTimeMs(rhs, params);

  return clause.includes(">=")
    ? Date.parse(row.expires_at) >= thresholdMs
    : Date.parse(row.expires_at) > thresholdMs;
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
  const expected = String(evalScalar(match[3], params));
  const actual = String(row[col as keyof StoredTokenEntry]);

  return match[2] === "=" ? actual === expected : actual !== expected;
}

function evalScalar(expr: string, params: unknown[]): unknown {
  const normalized = expr.trim();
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

function createFloorFetch(state: HarnessState): typeof fetch {
  return async (input, init) => {
    const req = readFetch(input, init);
    const url = new URL(req.url);

    if (url.origin !== FLOOR_URL) {
      return new Response("not found", { status: 404 });
    }

    return routeFloorRequest(url, req, init, state);
  };
}

function readFetch(
  input: string | URL | Request,
  init: RequestInit | undefined,
): { url: string; method: string; authHeader: string | null } {
  if (input instanceof Request) {
    return readRequestFetch(input, init);
  }

  return {
    url: String(input),
    method: (init?.method ?? "GET").toUpperCase(),
    authHeader: readAuthHeader(init?.headers),
  };
}

function readRequestFetch(
  request: Request,
  init: RequestInit | undefined,
): { url: string; method: string; authHeader: string | null } {
  const method = init?.method ?? request.method;
  const headers = init?.headers ?? request.headers;

  return {
    url: request.url,
    method: method.toUpperCase(),
    authHeader: readAuthHeader(headers),
  };
}

function readAuthHeader(headers: HeadersInit | undefined): string | null {
  return new Headers(headers).get("authorization");
}

function routeFloorRequest(
  url: URL,
  req: { method: string; authHeader: string | null },
  init: RequestInit | undefined,
  state: HarnessState,
): Response | Promise<Response> {
  if (req.method === "GET") {
    return routeFloorGet(url.pathname, req.authHeader, init, state);
  }
  const cancelMatch = /^\/assembly-runs\/([^/]+)\/cancel$/.exec(url.pathname);

  if (req.method === "POST" && cancelMatch) {
    return handleFloorCancel(cancelMatch[1], state);
  }

  return jsonResponse({ title: "Not Found", status: 404 }, 404);
}

function routeFloorGet(
  pathname: string,
  authHeader: string | null,
  init: RequestInit | undefined,
  state: HarnessState,
): Response | Promise<Response> {
  if (pathname === "/assembly-runs") {
    return jsonResponse({ items: [], nextCursor: null });
  }

  if (/\/events$/.test(pathname)) {
    return openSseResponse(init?.signal);
  }
  const getMatch = /^\/assembly-runs\/([^/]+)$/.exec(pathname);

  return getMatch
    ? handleFloorGet(getMatch[1], authHeader, state)
    : jsonResponse({ title: "Not Found", status: 404 }, 404);
}

function handleFloorGet(
  runId: string,
  authHeader: string | null,
  state: HarnessState,
): Response | Promise<Response> {
  state.polledRuns.push({ runId, authHeader });
  const outcome = state.runsById[runId] ?? { kind: "missing" };

  if (outcome.kind === "network-error") {
    return Promise.reject(new Error("ECONNREFUSED"));
  }

  if (outcome.kind === "error") {
    return jsonResponse({ title: "Internal Server Error", status: 500 }, 500);
  }

  if (outcome.kind === "missing") {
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
      outcome: outcome.outcome,
      reason: null,
      createdAt: "2026-11-26T09:00:00.000Z",
      finishedAt: outcome.finishedAt,
    },
    bag: {},
  });
}

function handleFloorCancel(runId: string, state: HarnessState): Response {
  if (state.cancelErrorRuns.has(runId)) {
    return jsonResponse({ title: "Internal Server Error", status: 500 }, 500);
  }

  return jsonResponse({ id: runId });
}

function openSseResponse(signal: AbortSignal | null | undefined): Response {
  const stream = new ReadableStream({
    start(controller) {
      if (signal?.aborted) {
        controller.close();

        return;
      }
      signal?.addEventListener("abort", () => controller.close(), {
        once: true,
      });
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
