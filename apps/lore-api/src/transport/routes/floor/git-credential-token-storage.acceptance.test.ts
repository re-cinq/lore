import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import {
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";
import { isSealedSecret, openSecret } from "../../../outbound/secret-cipher.js";

const INSTALLED_AT = new Date("2026-11-25T10:00:00.000Z");
const FLOOR_TOKEN = "floor-shared-token";
const FLOOR_URL = "http://floor.test";
const ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
const EXPIRES_AT = "2026-11-26T11:00:00Z";
const EXPIRES_AT_MS = Date.parse(EXPIRES_AT);
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

const EXISTING_TABLES = new Set([
  "lore.github_installations",
  "lore.run_starts",
  "lore.repos",
  "pipeline.audit_log",
  "lore.shared_token_uses",
]);

interface RecordedRunStart {
  runId: string;
  startKind: "person" | "event" | "schedule";
  actorGithubId: string | null;
  githubRepoId: string;
}

type FloorRunOutcome =
  | { kind: "run"; finishedAt: string | null; outcome: string | null }
  | { kind: "missing" }
  | { kind: "error" };

interface StoredTokenRow {
  id: string;
  table: string;
  columns: Record<string, unknown>;
}

type TimelineEvent =
  | { kind: "github:mint"; token: string }
  | {
      kind: "floor:read_run";
      runId: string;
      readIndex: number;
      txId: number | null;
      committedRowsAtMoment: StoredTokenRow[];
    }
  | { kind: "tx:begin"; txId: number }
  | { kind: "tx:commit"; txId: number }
  | { kind: "tx:commit_failed"; txId: number }
  | { kind: "tx:rollback"; txId: number }
  | { kind: "token:insert"; table: string; txId: number | null }
  | { kind: "token:update"; table: string; txId: number | null }
  | { kind: "http:responded" };

interface HarnessState {
  committedTokenRows: StoredTokenRow[];
  events: TimelineEvent[];
  txCounter: number;
  rowCounter: number;
  activeTxId: number | null;
  commitMode: "commit" | "fail-token-update";
}

interface PendingMutation {
  kind: "insert" | "update";
  apply: (rows: StoredTokenRow[]) => StoredTokenRow[];
}

describe("POST /api/floor/git-credential encrypted token storage and two-read hand-over (FR-190, FR-453, FR-454)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.FLOOR_GIT_CREDENTIAL_TOKEN = FLOOR_TOKEN;
    process.env.FLOOR_API_URL = FLOOR_URL;
    process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
    process.env.GITHUB_APP_INSTALLATION_ID = "42";
    process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-453" })(
    "stores the minted installation token encrypted under LORE_USER_TOKEN_ENCRYPTION_KEY with run, visit, and expiry in its own table before the second floor run-state read",
    async () => {
      const harness = await createHarness({
        runStarts: [personRunStart("run-store-1")],
        runsById: {
          "run-store-1": [activeRun(), activeRun()],
        },
        visitsById: ["visit-store-1"],
        mintedTokens: ["ghs_minted_store_1"],
      });

      const response = await requestCredential(harness.server, {
        runId: "run-store-1",
        visitId: "visit-store-1",
      });
      const secondRead = findRunRead(harness.state.events, "run-store-1", 2);
      const rowAtSecondRead = secondRead?.committedRowsAtMoment[0];

      expect({
        statusCode: response.statusCode,
        secondReadSeen: secondRead !== undefined,
        rowsAtSecondRead: secondRead?.committedRowsAtMoment.length ?? 0,
        tableIsOwn:
          rowAtSecondRead !== undefined &&
          !EXISTING_TABLES.has(rowAtSecondRead.table),
        hasRunId: rowContainsValue(rowAtSecondRead, "run-store-1"),
        hasVisitId: rowContainsValue(rowAtSecondRead, "visit-store-1"),
        hasExpiry: rowHasTimestamp(rowAtSecondRead, EXPIRES_AT_MS),
        stateAtSecondRead: rowStateOf(rowAtSecondRead),
        plaintextAbsent: !rowContainsSubstring(
          rowAtSecondRead,
          "ghs_minted_store_1",
        ),
        decryptedToken: decryptRowToken(rowAtSecondRead, ENCRYPTION_KEY),
      }).toEqual({
        statusCode: 200,
        secondReadSeen: true,
        rowsAtSecondRead: 1,
        tableIsOwn: true,
        hasRunId: true,
        hasVisitId: true,
        hasExpiry: true,
        stateAtSecondRead: "minted",
        plaintextAbsent: true,
        decryptedToken: "ghs_minted_store_1",
      });
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-454" })(
    "transitions the stored row to handed_over inside the second floor read transaction and returns the token only after commit, returning no token when commit fails",
    async () => {
      const harness = await createHarness({
        runStarts: [
          personRunStart("run-handover"),
          personRunStart("run-commit-fail"),
        ],
        runsById: {
          "run-handover": [activeRun(), activeRun()],
          "run-commit-fail": [activeRun(), activeRun()],
        },
        visitsById: ["visit-handover", "visit-commit-fail"],
        mintedTokens: ["ghs_minted_handover", "ghs_minted_commit_fail"],
      });

      const okResponse = await requestCredential(harness.server, {
        runId: "run-handover",
        visitId: "visit-handover",
      });

      harness.state.events.push({ kind: "http:responded" });
      const okSummary = {
        okStatus: okResponse.statusCode,
        okBody: okResponse.result,
        ...summarizeHandoverOrder(harness.state.events, "run-handover"),
        handoverRowState: rowStateOf(
          findRowForRun(harness.state.committedTokenRows, "run-handover"),
        ),
      };

      harness.state.commitMode = "fail-token-update";
      const failResponse = await requestCredential(harness.server, {
        runId: "run-commit-fail",
        visitId: "visit-commit-fail",
      });
      const failedCommitRow = findRowForRun(
        harness.state.committedTokenRows,
        "run-commit-fail",
      );

      expect({
        ...okSummary,
        failStatus: failResponse.statusCode,
        failResponseContainsToken: failResponse.payload.includes(
          "ghs_minted_commit_fail",
        ),
        failedCommitRowState: rowStateOf(failedCommitRow),
      }).toEqual({
        okStatus: 200,
        okBody: { username: "x-access-token", password: "ghs_minted_handover" },
        secondReadInSameTxAsUpdate: true,
        commitBeforeResponse: true,
        handoverRowState: "handed_over",
        failStatus: 500,
        failResponseContainsToken: false,
        failedCommitRowState: "minted",
      });
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-190" })(
    "marks the token row for revocation and returns no token when the second floor read finds the run ended or cancelled meanwhile",
    async () => {
      const harness = await createHarness({
        runStarts: [
          personRunStart("run-cancelled"),
          personRunStart("run-ended"),
        ],
        runsById: {
          "run-cancelled": [activeRun(), cancelledRun()],
          "run-ended": [activeRun(), endedRun()],
        },
        visitsById: ["visit-cancelled", "visit-ended"],
        mintedTokens: ["ghs_minted_cancelled", "ghs_minted_ended"],
      });

      const cancelledResponse = await requestCredential(harness.server, {
        runId: "run-cancelled",
        visitId: "visit-cancelled",
      });
      const endedResponse = await requestCredential(harness.server, {
        runId: "run-ended",
        visitId: "visit-ended",
      });

      const cancelledRow = findRowForRun(
        harness.state.committedTokenRows,
        "run-cancelled",
      );
      const endedRow = findRowForRun(
        harness.state.committedTokenRows,
        "run-ended",
      );

      expect({
        cancelledStatus: cancelledResponse.statusCode,
        cancelledPayloadHasToken: cancelledResponse.payload.includes(
          "ghs_minted_cancelled",
        ),
        cancelledRowState: rowStateOf(cancelledRow),
        cancelledDecryptedToken: decryptRowToken(cancelledRow, ENCRYPTION_KEY),
        endedStatus: endedResponse.statusCode,
        endedPayloadHasToken:
          endedResponse.payload.includes("ghs_minted_ended"),
        endedRowState: rowStateOf(endedRow),
        endedDecryptedToken: decryptRowToken(endedRow, ENCRYPTION_KEY),
      }).toEqual({
        cancelledStatus: 403,
        cancelledPayloadHasToken: false,
        cancelledRowState: "marked",
        cancelledDecryptedToken: "ghs_minted_cancelled",
        endedStatus: 403,
        endedPayloadHasToken: false,
        endedRowState: "marked",
        endedDecryptedToken: "ghs_minted_ended",
      });
    },
  );

  it("refuses without handing the token over when the second floor run-state read errors or finds the run gone", async () => {
    const harness = await createHarness({
      runStarts: [
        personRunStart("run-floor-error"),
        personRunStart("run-floor-gone"),
      ],
      runsById: {
        "run-floor-error": [activeRun(), { kind: "error" }],
        "run-floor-gone": [activeRun(), { kind: "missing" }],
      },
      visitsById: ["visit-floor-error", "visit-floor-gone"],
      mintedTokens: ["ghs_minted_floor_error", "ghs_minted_floor_gone"],
    });

    const errorResponse = await requestCredential(harness.server, {
      runId: "run-floor-error",
      visitId: "visit-floor-error",
    });
    const goneResponse = await requestCredential(harness.server, {
      runId: "run-floor-gone",
      visitId: "visit-floor-gone",
    });

    expect({
      errorRefused: errorResponse.statusCode !== 200,
      errorPayloadHasToken: errorResponse.payload.includes(
        "ghs_minted_floor_error",
      ),
      errorRowHandedOver:
        rowStateOf(
          findRowForRun(harness.state.committedTokenRows, "run-floor-error"),
        ) === "handed_over",
      goneStatus: goneResponse.statusCode,
      gonePayloadHasToken: goneResponse.payload.includes(
        "ghs_minted_floor_gone",
      ),
      goneRowState: rowStateOf(
        findRowForRun(harness.state.committedTokenRows, "run-floor-gone"),
      ),
    }).toEqual({
      errorRefused: true,
      errorPayloadHasToken: false,
      errorRowHandedOver: false,
      goneStatus: 403,
      gonePayloadHasToken: false,
      goneRowState: "marked",
    });
  });

  it("mints and stores nothing for a caller with no or a made-up bearer, or a run already ended at the first read", async () => {
    const harness = await createHarness({
      runStarts: [personRunStart("run-refused"), personRunStart("run-done")],
      runsById: {
        "run-refused": [activeRun(), activeRun()],
        "run-done": [endedRun(), endedRun()],
      },
      visitsById: ["visit-refused", "visit-done"],
      mintedTokens: ["ghs_should_not_mint"],
    });
    const payload = {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-refused",
      visitId: "visit-refused",
    };

    const noBearer = await harness.server.inject({
      method: "POST",
      url: "/api/floor/git-credential",
      payload,
    });
    const madeUpBearer = await harness.server.inject({
      method: "POST",
      url: "/api/floor/git-credential",
      headers: { authorization: "Bearer made-up-floor-token" },
      payload,
    });
    const endedRunResponse = await requestCredential(harness.server, {
      runId: "run-done",
      visitId: "visit-done",
    });

    expect({
      noBearerStatus: noBearer.statusCode,
      madeUpBearerStatus: madeUpBearer.statusCode,
      endedRunStatus: endedRunResponse.statusCode,
      mints: harness.state.events.filter(
        (entry) => entry.kind === "github:mint",
      ).length,
      storedRows: harness.state.committedTokenRows.length,
    }).toEqual({
      noBearerStatus: 401,
      madeUpBearerStatus: 401,
      endedRunStatus: 403,
      mints: 0,
      storedRows: 0,
    });
  });
});

function personRunStart(runId: string): RecordedRunStart {
  return {
    runId,
    startKind: "person",
    actorGithubId: "123",
    githubRepoId: "2002",
  };
}

function activeRun(): FloorRunOutcome {
  return { kind: "run", finishedAt: null, outcome: null };
}

function cancelledRun(): FloorRunOutcome {
  return {
    kind: "run",
    finishedAt: "2026-11-26T10:05:00.000Z",
    outcome: "cancelled",
  };
}

function endedRun(): FloorRunOutcome {
  return {
    kind: "run",
    finishedAt: "2026-11-26T10:05:00.000Z",
    outcome: "succeeded",
  };
}

async function requestCredential(
  server: ReturnType<typeof buildServer>,
  body: { runId: string; visitId: string },
) {
  return server.inject({
    method: "POST",
    url: "/api/floor/git-credential",
    headers: { authorization: `Bearer ${FLOOR_TOKEN}` },
    payload: {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: body.runId,
      visitId: body.visitId,
    },
  });
}

function findRunRead(
  events: TimelineEvent[],
  runId: string,
  readIndex: number,
) {
  return events.find(
    (entry): entry is Extract<TimelineEvent, { kind: "floor:read_run" }> =>
      entry.kind === "floor:read_run" &&
      entry.runId === runId &&
      entry.readIndex === readIndex,
  );
}

function findRowForRun(
  rows: StoredTokenRow[],
  runId: string,
): StoredTokenRow | undefined {
  return rows.find((row) => rowContainsValue(row, runId));
}

function rowContainsValue(
  row: StoredTokenRow | undefined,
  expected: string,
): boolean {
  if (!row) {
    return false;
  }

  return Object.values(row.columns).some((value) => String(value) === expected);
}

function rowContainsSubstring(
  row: StoredTokenRow | undefined,
  needle: string,
): boolean {
  if (!row) {
    return false;
  }

  return Object.values(row.columns).some((value) =>
    String(value ?? "").includes(needle),
  );
}

function rowHasTimestamp(
  row: StoredTokenRow | undefined,
  expectedMs: number,
): boolean {
  if (!row) {
    return false;
  }

  return Object.values(row.columns).some((value) => {
    if (value instanceof Date) {
      return value.getTime() === expectedMs;
    }

    return typeof value === "string" && Date.parse(value) === expectedMs;
  });
}

function rowStateOf(row: StoredTokenRow | undefined): string | null {
  if (!row) {
    return null;
  }

  const candidate = Object.values(row.columns).find((value) =>
    isKnownTokenState(value),
  );

  return candidate ? normalizeTokenState(String(candidate)) : null;
}

function isKnownTokenState(value: unknown): boolean {
  if (typeof value !== "string") {
    return false;
  }
  const normalized = normalizeTokenState(value);

  return (
    normalized === "minted" ||
    normalized === "handed_over" ||
    normalized === "marked" ||
    normalized === "revoked" ||
    normalized === "expired"
  );
}

function normalizeTokenState(raw: string): string {
  return raw.trim().toLowerCase().replaceAll(" ", "_");
}

function decryptRowToken(
  row: StoredTokenRow | undefined,
  key: string,
): string | null {
  if (!row) {
    return null;
  }

  const sealed = Object.values(row.columns).find(
    (value): value is string =>
      typeof value === "string" && isSealedSecret(value),
  );

  if (!sealed) {
    return null;
  }
  const opened = openSecret(sealed, key, "installation token");

  return extractOpenedToken(opened);
}

function extractOpenedToken(opened: string): string {
  try {
    const parsed = JSON.parse(opened) as { token?: string } | string;

    return typeof parsed === "object" && parsed?.token ? parsed.token : opened;
  } catch {
    return opened;
  }
}

function summarizeHandoverOrder(events: TimelineEvent[], runId: string) {
  const secondRead = findRunRead(events, runId, 2);
  const updateEvent = events.find((entry) => entry.kind === "token:update");
  const commitEvent = findCommitForUpdate(events, updateEvent);

  return {
    secondReadInSameTxAsUpdate: sameTransaction(secondRead, updateEvent),
    commitBeforeResponse:
      updateEvent !== undefined &&
      commitEvent !== undefined &&
      events.indexOf(updateEvent) < events.indexOf(commitEvent) &&
      events.indexOf(commitEvent) < indexOfKind(events, "http:responded"),
  };
}

function findCommitForUpdate(
  events: TimelineEvent[],
  updateEvent: TimelineEvent | undefined,
): TimelineEvent | undefined {
  if (updateEvent?.kind !== "token:update" || updateEvent.txId === null) {
    return undefined;
  }

  return events.find(
    (entry) => entry.kind === "tx:commit" && entry.txId === updateEvent.txId,
  );
}

function sameTransaction(
  readEvent: Extract<TimelineEvent, { kind: "floor:read_run" }> | undefined,
  updateEvent: TimelineEvent | undefined,
): boolean {
  return (
    readEvent !== undefined &&
    readEvent.txId !== null &&
    updateEvent?.kind === "token:update" &&
    readEvent.txId === updateEvent.txId
  );
}

function indexOfKind(
  events: TimelineEvent[],
  kind: TimelineEvent["kind"],
): number {
  return events.findIndex((entry) => entry.kind === kind);
}

async function createHarness(options: {
  runStarts: RecordedRunStart[];
  runsById: Record<string, FloorRunOutcome[]>;
  visitsById: string[];
  mintedTokens: string[];
}) {
  const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

  await installations.upsert({
    installationId: "42",
    accountLogin: "acme",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });

  const state: HarnessState = {
    committedTokenRows: [],
    events: [],
    txCounter: 0,
    rowCounter: 0,
    activeTxId: null,
    commitMode: "commit",
  };
  const pool = createTransactionalPool({
    installations,
    runStarts: options.runStarts,
    state,
  });

  globalThis.fetch = createFetch({
    runsById: options.runsById,
    visitsById: new Set(options.visitsById),
    mintedTokens: [...options.mintedTokens],
    state,
  });

  return {
    server: buildServer(() => pool as never),
    state,
  };
}

function createTransactionalPool(options: {
  installations: InMemoryGithubInstallations;
  runStarts: RecordedRunStart[];
  state: HarnessState;
}) {
  const pool = makePool();

  pool.query.mockImplementation((rawSql: string, params: unknown[] = []) =>
    executeQuery(options, null, String(rawSql), params),
  );
  pool.connect.mockImplementation(async () => createPoolClient(options));

  return pool;
}

function createPoolClient(options: {
  installations: InMemoryGithubInstallations;
  runStarts: RecordedRunStart[];
  state: HarnessState;
}) {
  const session: { txId: number | null; pending: PendingMutation[] } = {
    txId: null,
    pending: [],
  };

  const query = vi.fn(async (rawSql: string, params: unknown[] = []) => {
    const sql = String(rawSql).trim();
    const controlResult = handleTxControl(options.state, session, sql);

    if (controlResult) {
      return controlResult;
    }

    return executeQuery(
      options,
      session.txId === null
        ? null
        : { txId: session.txId, pending: session.pending },
      sql,
      params,
    );
  });

  return { query, release: vi.fn() };
}

function handleTxControl(
  state: HarnessState,
  session: { txId: number | null; pending: PendingMutation[] },
  sql: string,
) {
  if (/^BEGIN\b/i.test(sql)) {
    return beginTx(state, session);
  }

  if (/^COMMIT\b/i.test(sql)) {
    return commitTx(state, session);
  }

  return /^ROLLBACK\b/i.test(sql) ? rollbackTx(state, session) : null;
}

function beginTx(
  state: HarnessState,
  session: { txId: number | null; pending: PendingMutation[] },
) {
  session.txId = ++state.txCounter;
  session.pending = [];
  state.activeTxId = session.txId;
  state.events.push({ kind: "tx:begin", txId: session.txId });

  return { rows: [], rowCount: 0 };
}

function rollbackTx(
  state: HarnessState,
  session: { txId: number | null; pending: PendingMutation[] },
) {
  state.events.push({ kind: "tx:rollback", txId: session.txId ?? 0 });
  state.activeTxId = null;
  session.txId = null;
  session.pending = [];

  return { rows: [], rowCount: 0 };
}

function commitTx(
  state: HarnessState,
  session: { txId: number | null; pending: PendingMutation[] },
) {
  const txId = session.txId ?? 0;
  const hasTokenUpdate = session.pending.some(
    (entry) => entry.kind === "update",
  );

  if (state.commitMode === "fail-token-update" && hasTokenUpdate) {
    state.events.push({ kind: "tx:commit_failed", txId });
    state.activeTxId = null;
    session.txId = null;
    session.pending = [];
    throw new Error("db commit failed");
  }

  for (const mutation of session.pending) {
    state.committedTokenRows = mutation.apply(state.committedTokenRows);
  }
  state.events.push({ kind: "tx:commit", txId });
  state.activeTxId = null;
  session.txId = null;
  session.pending = [];

  return { rows: [], rowCount: 0 };
}

async function executeQuery(
  options: {
    installations: InMemoryGithubInstallations;
    runStarts: RecordedRunStart[];
    state: HarnessState;
  },
  txContext: { txId: number; pending: PendingMutation[] } | null,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("lore.github_installations")) {
    return queryInstallationRow(options.installations, params);
  }

  if (sql.includes("lore.run_starts")) {
    return queryRunStartRow(options.runStarts, params);
  }

  if (sql.includes("lore.repos")) {
    return queryRepoRow(params);
  }

  if (sql.includes("pipeline.audit_log")) {
    return { rows: [], rowCount: 1 };
  }

  return executeTokenTableQuery(options.state, txContext, sql, params);
}

async function queryInstallationRow(
  installations: InMemoryGithubInstallations,
  params: unknown[],
) {
  const row = await installations.findByAccount(String(params[0] ?? ""));

  return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
}

function queryRunStartRow(runStarts: RecordedRunStart[], params: unknown[]) {
  const runId = String(params[0] ?? "");
  const found = runStarts.find((entry) => entry.runId === runId);

  if (!found) {
    return { rows: [], rowCount: 0 };
  }

  return {
    rows: [
      {
        run_id: found.runId,
        start_kind: found.startKind,
        actor_github_id: found.actorGithubId,
        github_repo_id: found.githubRepoId,
        created_at: INSTALLED_AT,
      },
    ],
    rowCount: 1,
  };
}

function queryRepoRow(params: unknown[]) {
  const fullName = String(params[0] ?? "").toLowerCase();

  if (fullName !== "acme/app") {
    return { rows: [], rowCount: 0 };
  }

  return {
    rows: [{ found: 1, github_id: "2002", id_count: 1, settings: null }],
    rowCount: 1,
  };
}

function executeTokenTableQuery(
  state: HarnessState,
  txContext: { txId: number; pending: PendingMutation[] } | null,
  sql: string,
  params: unknown[],
) {
  if (/^\s*INSERT\s+INTO\b/i.test(sql)) {
    return handleTokenInsert(state, txContext, sql, params);
  }

  if (/^\s*UPDATE\b/i.test(sql)) {
    return handleTokenUpdate(state, txContext, sql, params);
  }

  if (/^\s*SELECT\b/i.test(sql)) {
    return handleTokenSelect(state, txContext, sql, params);
  }

  return { rows: [], rowCount: 0 };
}

function handleTokenInsert(
  state: HarnessState,
  txContext: { txId: number; pending: PendingMutation[] } | null,
  sql: string,
  params: unknown[],
) {
  const table = extractTargetTable(sql, /INSERT\s+INTO\s+([a-z0-9_."]+)/i);
  const columns = mapInsertValues(sql, params);
  const id = String(columns.id ?? `token-row-${++state.rowCounter}`);
  const row: StoredTokenRow = {
    id,
    table,
    columns: { id, ...columns },
  };

  applyTokenMutation(state, txContext, "insert", (rows) => [...rows, row]);
  state.events.push({
    kind: "token:insert",
    table,
    txId: txContext?.txId ?? null,
  });

  return { rows: [projectStoredRow(row)], rowCount: 1 };
}

function handleTokenUpdate(
  state: HarnessState,
  txContext: { txId: number; pending: PendingMutation[] } | null,
  sql: string,
  params: unknown[],
) {
  const assignments = parseSetAssignments(sql, params);
  const predicates = parseWherePredicates(sql, params);
  const matched = projectedRowsFor(state, txContext).filter((row) =>
    rowMatchesPredicates(row, predicates),
  );
  const matchedIds = new Set(matched.map((row) => row.id));

  applyTokenMutation(state, txContext, "update", (rows) =>
    rows.map((row) =>
      matchedIds.has(row.id)
        ? { ...row, columns: { ...row.columns, ...assignments } }
        : row,
    ),
  );
  state.events.push({
    kind: "token:update",
    table: extractTargetTable(sql, /UPDATE\s+([a-z0-9_."]+)/i),
    txId: txContext?.txId ?? null,
  });

  const updated = matched.map((row) =>
    projectStoredRow({ ...row, columns: { ...row.columns, ...assignments } }),
  );

  return { rows: updated, rowCount: updated.length };
}

function handleTokenSelect(
  state: HarnessState,
  txContext: { txId: number; pending: PendingMutation[] } | null,
  sql: string,
  params: unknown[],
) {
  const table = extractTargetTable(sql, /\bFROM\s+([a-z0-9_."]+)/i);
  const predicates = parseWherePredicates(sql, params);
  const rows = projectedRowsFor(state, txContext)
    .filter((row) => !table || row.table === table)
    .filter((row) => rowMatchesPredicates(row, predicates))
    .map(projectStoredRow);

  return { rows, rowCount: rows.length };
}

function projectedRowsFor(
  state: HarnessState,
  txContext: { txId: number; pending: PendingMutation[] } | null,
): StoredTokenRow[] {
  let rows = cloneRows(state.committedTokenRows);

  if (txContext) {
    for (const mutation of txContext.pending) {
      rows = mutation.apply(rows);
    }
  }

  return rows;
}

function applyTokenMutation(
  state: HarnessState,
  txContext: { txId: number; pending: PendingMutation[] } | null,
  kind: "insert" | "update",
  apply: (rows: StoredTokenRow[]) => StoredTokenRow[],
): void {
  if (txContext) {
    txContext.pending.push({ kind, apply });

    return;
  }
  state.committedTokenRows = apply(state.committedTokenRows);
}

function projectStoredRow(row: StoredTokenRow): Record<string, unknown> {
  const projected: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(row.columns)) {
    projected[key] = value;
    projected[toCamelCase(key)] = value;
  }

  return projected;
}

function extractTargetTable(sql: string, pattern: RegExp): string {
  const match = pattern.exec(sql);

  return match ? match[1].replaceAll('"', "") : "unknown";
}

function mapInsertValues(
  sql: string,
  params: unknown[],
): Record<string, unknown> {
  const match =
    /\(([^)]+)\)\s*VALUES\s*\(([\s\S]*?)\)(?:\s+ON\s+CONFLICT|\s+RETURNING|\s*$)/i.exec(
      sql,
    );

  if (!match) {
    return {};
  }
  const cols = splitTopLevelCommas(match[1]).map((col) =>
    col.trim().replaceAll('"', ""),
  );
  const exprs = splitTopLevelCommas(match[2]).map((expr) =>
    evalSqlExpr(expr, params),
  );

  return Object.fromEntries(cols.map((col, idx) => [col, exprs[idx]]));
}

function parseSetAssignments(
  sql: string,
  params: unknown[],
): Record<string, unknown> {
  const match = /\bSET\b([\s\S]*?)(?:\bWHERE\b|\bRETURNING\b|$)/i.exec(sql);

  if (!match) {
    return {};
  }
  const assignments: Record<string, unknown> = {};

  for (const part of splitTopLevelCommas(match[1])) {
    const eqIdx = part.indexOf("=");

    if (eqIdx !== -1) {
      const col = part.slice(0, eqIdx).trim().replaceAll('"', "");
      const expr = part.slice(eqIdx + 1).trim();

      assignments[col] = evalSqlExpr(expr, params);
    }
  }

  return assignments;
}

function parseWherePredicates(
  sql: string,
  params: unknown[],
): Array<{ col: string; value: unknown }> {
  const match =
    /\bWHERE\b([\s\S]*?)(?:\bRETURNING\b|\bORDER\b|\bLIMIT\b|$)/i.exec(sql);

  if (!match) {
    return [];
  }

  return match[1]
    .split(/\bAND\b/i)
    .map((part) => parseSingleEquality(part, params))
    .filter(
      (entry): entry is { col: string; value: unknown } => entry !== null,
    );
}

function parseSingleEquality(
  clause: string,
  params: unknown[],
): { col: string; value: unknown } | null {
  const match = /^\s*([a-z0-9_."]+)\s*=\s*([\s\S]+?)\s*$/i.exec(clause);

  if (!match) {
    return null;
  }
  const col = match[1].split(".").at(-1)?.replaceAll('"', "") ?? "";

  return { col, value: evalSqlExpr(match[2], params) };
}

function rowMatchesPredicates(
  row: StoredTokenRow,
  predicates: Array<{ col: string; value: unknown }>,
): boolean {
  return predicates.every(
    ({ col, value }) => String(row.columns[col]) === String(value),
  );
}

function evalSqlExpr(expr: string, params: unknown[]): unknown {
  const normalized = expr.trim();
  const paramMatch = /^\$(\d+)(?:::[a-z0-9_ ]+)?$/i.exec(normalized);

  if (paramMatch) {
    return params[Number(paramMatch[1]) - 1];
  }

  const literalMatch = /^'([^']*)'(?:::[a-z0-9_ ]+)?$/i.exec(normalized);

  if (literalMatch) {
    return literalMatch[1];
  }

  if (/^null$/i.test(normalized)) {
    return null;
  }

  return /^now\(\)$/i.test(normalized) ? INSTALLED_AT : normalized;
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;

  for (let idx = 0; idx < text.length; idx += 1) {
    const ch = text[idx];

    depth = nextParenDepth(depth, ch);

    if (ch === "," && depth === 0) {
      parts.push(text.slice(start, idx));
      start = idx + 1;
    }
  }
  parts.push(text.slice(start));

  return parts;
}

function nextParenDepth(depth: number, ch: string): number {
  if (ch === "(") {
    return depth + 1;
  }

  return ch === ")" ? Math.max(0, depth - 1) : depth;
}

function toCamelCase(name: string): string {
  return name.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function cloneRows(rows: StoredTokenRow[]): StoredTokenRow[] {
  return rows.map((row) => ({
    id: row.id,
    table: row.table,
    columns: { ...row.columns },
  }));
}

function createFetch(options: {
  runsById: Record<string, FloorRunOutcome[]>;
  visitsById: Set<string>;
  mintedTokens: string[];
  state: HarnessState;
}): typeof fetch {
  const readCounts = new Map<string, number>();

  return async (input, init) => {
    const req = await readFetchRequest(input, init);
    const url = new URL(req.url);

    if (url.origin === FLOOR_URL) {
      return handleFloor(url, req.method, options, readCounts);
    }

    if (url.hostname === "api.github.com") {
      return handleGithub(url, req.method, req.bodyText, options);
    }

    return new Response("not found", { status: 404 });
  };
}

async function readFetchRequest(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Promise<{ url: string; method: string; bodyText: string }> {
  if (input instanceof Request) {
    return {
      url: input.url,
      method: resolveMethod(init?.method, input.method),
      bodyText: await input.clone().text(),
    };
  }

  return {
    url: String(input),
    method: resolveMethod(init?.method, "GET"),
    bodyText: typeof init?.body === "string" ? init.body : "",
  };
}

function resolveMethod(override: string | undefined, fallback: string): string {
  return (override ?? fallback).toUpperCase();
}

function handleFloor(
  url: URL,
  method: string,
  options: {
    runsById: Record<string, FloorRunOutcome[]>;
    visitsById: Set<string>;
    state: HarnessState;
  },
  readCounts: Map<string, number>,
): Response {
  if (method !== "GET") {
    return jsonResponse({ title: "Not Found", status: 404 }, 404);
  }
  const runMatch = /^\/assembly-runs\/([^/]+)$/.exec(url.pathname);

  if (runMatch) {
    return handleFloorRunGet(runMatch[1], options, readCounts);
  }
  const visitMatch = /^\/station-runs\/([^/]+)$/.exec(url.pathname);

  return visitMatch
    ? handleFloorVisitGet(visitMatch[1], options.visitsById)
    : jsonResponse({ title: "Not Found", status: 404 }, 404);
}

function handleFloorRunGet(
  runId: string,
  options: {
    runsById: Record<string, FloorRunOutcome[]>;
    state: HarnessState;
  },
  readCounts: Map<string, number>,
): Response {
  const count = (readCounts.get(runId) ?? 0) + 1;

  readCounts.set(runId, count);
  options.state.events.push({
    kind: "floor:read_run",
    runId,
    readIndex: count,
    txId: options.state.activeTxId,
    committedRowsAtMoment: cloneRows(options.state.committedTokenRows),
  });
  const sequence = options.runsById[runId] ?? [activeRun()];
  const outcome = sequence[Math.min(count - 1, sequence.length - 1)];

  return floorRunResponse(runId, outcome);
}

function floorRunResponse(runId: string, outcome: FloorRunOutcome): Response {
  if (outcome.kind === "missing") {
    return jsonResponse({ title: "Not Found", status: 404 }, 404);
  }

  if (outcome.kind === "error") {
    return jsonResponse({ title: "Internal Server Error", status: 500 }, 500);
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
      createdAt: "2026-11-25T10:00:00.000Z",
      finishedAt: outcome.finishedAt,
    },
    bag: {},
  });
}

function handleFloorVisitGet(visitId: string, visits: Set<string>): Response {
  if (!visits.has(visitId)) {
    return jsonResponse({ title: "Not Found", status: 404 }, 404);
  }

  return jsonResponse({
    id: visitId,
    runId: visitId.replace("visit-", "run-"),
    report: null,
  });
}

function handleGithub(
  url: URL,
  method: string,
  bodyText: string,
  options: { mintedTokens: string[]; state: HarnessState },
): Response {
  if (
    method === "POST" &&
    url.pathname === "/app/installations/42/access_tokens"
  ) {
    return handleGithubAccessTokenMint(bodyText, options);
  }

  return method === "GET"
    ? handleGithubGet(url.pathname)
    : jsonResponse({ message: "Not Found" }, 404);
}

function handleGithubGet(pathname: string): Response {
  const responses: Record<string, unknown> = {
    "/repos/acme/app": {
      id: 2002,
      name: "app",
      full_name: "acme/app",
      owner: { id: 2001, login: "acme" },
      default_branch: "main",
    },
    "/user/123": { id: 123, login: "alice" },
    "/repos/acme/app/collaborators/alice/permission": { permission: "write" },
  };
  const body = responses[pathname];

  return body
    ? jsonResponse(body)
    : jsonResponse({ message: "Not Found" }, 404);
}

function handleGithubAccessTokenMint(
  bodyText: string,
  options: { mintedTokens: string[]; state: HarnessState },
): Response {
  const body = bodyText
    ? (JSON.parse(bodyText) as { permissions?: Record<string, string> })
    : {};

  if (!body.permissions) {
    return jsonResponse(
      { token: "ghs_app_read_auth", expires_at: EXPIRES_AT },
      201,
    );
  }
  const token = options.mintedTokens.shift() ?? "ghs_minted_default";

  options.state.events.push({ kind: "github:mint", token });

  return jsonResponse({ token, expires_at: EXPIRES_AT }, 201);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
