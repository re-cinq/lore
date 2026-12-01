import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

interface WindowState {
  started_at: Date;
  heartbeat_at: Date;
}

interface UseRecord {
  used_at: Date;
  caller: string | null;
}

const ADMIN_DB_TOKEN = "readiness-admin-db-token";
const READER_DB_TOKEN = "readiness-reader-db-token";
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DAY_0 = new Date("2026-11-01T00:00:00.000Z");
const DAY_20 = new Date(DAY_0.getTime() + 20 * DAY_MS);
const DAY_29 = new Date(DAY_0.getTime() + 29 * DAY_MS);
const DAY_30 = new Date(DAY_0.getTime() + 30 * DAY_MS);
const DAY_50 = new Date(DAY_0.getTime() + 50 * DAY_MS);
const DAY_7 = new Date(DAY_0.getTime() + 7 * DAY_MS);
const START_NOW = new Date("2026-11-25T12:00:00.000Z");

const ORIGINAL_ENV = { ...process.env };

describe("GET /api/shared-token/readiness and observation window (FR-124, FR-125, FR-126)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: DAY_29, toFake: ["Date"] });
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...ORIGINAL_ENV };
  });

  it("reports ready false at 29 days and ready true at 30 days after window start, and refuses callers without admin scope with 403", async () => {
    const { server } = createReadinessServer({
      window: { started_at: DAY_0, heartbeat_at: DAY_0 },
      uses: [],
    });

    const forbidden = await getReadiness(server, READER_DB_TOKEN);
    const day29 = await getReadiness(server, ADMIN_DB_TOKEN);

    vi.setSystemTime(DAY_30);

    const day30 = await getReadiness(server, ADMIN_DB_TOKEN);

    expect(forbidden.statusCode).toBe(403);
    expect(JSON.parse(day29.payload)).toEqual({
      ready: false,
      ready_at: DAY_30.toISOString(),
      window_started_at: DAY_0.toISOString(),
      last_use_at: null,
      withdrawn: false,
      quiet_days: 30,
    });
    expect(JSON.parse(day30.payload)).toEqual({
      ready: true,
      ready_at: DAY_30.toISOString(),
      window_started_at: DAY_0.toISOString(),
      last_use_at: null,
      withdrawn: false,
      quiet_days: 30,
    });
  });

  it("restarts the 30-day countdown from a recorded use on day 20 including one with null caller, and leaves ready_at where it is when asked with the shared token", async () => {
    vi.setSystemTime(DAY_30);

    const { server } = createReadinessServer({
      window: { started_at: DAY_0, heartbeat_at: DAY_0 },
      uses: [{ used_at: DAY_20, caller: null }],
    });

    const day30 = await getReadiness(server, ADMIN_DB_TOKEN);

    vi.setSystemTime(DAY_50);

    const day50Admin = await getReadiness(server, ADMIN_DB_TOKEN);
    const day50Shared = await getReadiness(server, LEGACY_TOKEN);

    expect({
      status: day30.statusCode,
      body: JSON.parse(day30.payload),
    }).toEqual({
      status: 200,
      body: {
        ready: false,
        ready_at: DAY_50.toISOString(),
        window_started_at: DAY_0.toISOString(),
        last_use_at: DAY_20.toISOString(),
        withdrawn: false,
        quiet_days: 30,
      },
    });
    expect({
      status: day50Admin.statusCode,
      body: JSON.parse(day50Admin.payload),
    }).toEqual({
      status: 200,
      body: {
        ready: true,
        ready_at: DAY_50.toISOString(),
        window_started_at: DAY_0.toISOString(),
        last_use_at: DAY_20.toISOString(),
        withdrawn: false,
        quiet_days: 30,
      },
    });
    expect({
      status: day50Shared.statusCode,
      body: JSON.parse(day50Shared.payload),
    }).toEqual({
      status: 200,
      body: {
        ready: true,
        ready_at: DAY_50.toISOString(),
        window_started_at: DAY_0.toISOString(),
        last_use_at: DAY_20.toISOString(),
        withdrawn: false,
        quiet_days: 30,
      },
    });
  });

  it("records no use for the readiness question asked with the shared token, and still records one for another route asked with it", async () => {
    const { server, uses } = createReadinessServer({
      window: { started_at: DAY_0, heartbeat_at: DAY_0 },
      uses: [],
    });

    await getReadiness(server, LEGACY_TOKEN);

    const afterQuestion = uses.length;

    await server.inject({
      method: "GET",
      url: "/api/tokens",
      headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
    });

    expect({ afterQuestion, afterOtherRoute: uses.length }).toEqual({
      afterQuestion: 0,
      afterOtherRoute: 1,
    });
  });

  it("counts LORE_SHARED_TOKEN_QUIET_DAYS instead of 30 days and says so: with 7, the token is ready 7 days after the window start", async () => {
    process.env.LORE_SHARED_TOKEN_QUIET_DAYS = "7";
    vi.setSystemTime(DAY_7);

    const { server } = createReadinessServer({
      window: { started_at: DAY_0, heartbeat_at: DAY_0 },
      uses: [],
    });

    expect(
      JSON.parse((await getReadiness(server, ADMIN_DB_TOKEN)).payload),
    ).toEqual({
      ready: true,
      ready_at: DAY_7.toISOString(),
      window_started_at: DAY_0.toISOString(),
      last_use_at: null,
      withdrawn: false,
      quiet_days: 7,
    });
  });

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-530",
  })(
    "reports withdrawn true once lore-api's environment holds no LORE_INGEST_TOKEN, keeping the window's fields, and refuses the former token with 401",
    async () => {
      vi.setSystemTime(DAY_30);

      const { server, uses } = createReadinessServer({
        window: { started_at: DAY_0, heartbeat_at: DAY_0 },
        uses: [],
      });
      const before = await getReadiness(server, ADMIN_DB_TOKEN);

      delete process.env.LORE_INGEST_TOKEN;

      const after = await getReadiness(server, ADMIN_DB_TOKEN);
      const formerToken = await getReadiness(server, LEGACY_TOKEN);

      expect({
        before: JSON.parse(before.payload),
        after: JSON.parse(after.payload),
        formerTokenStatus: formerToken.statusCode,
        usesRecorded: uses.length,
      }).toEqual({
        before: {
          ready: true,
          ready_at: DAY_30.toISOString(),
          window_started_at: DAY_0.toISOString(),
          last_use_at: null,
          withdrawn: false,
          quiet_days: 30,
        },
        after: {
          ready: true,
          ready_at: DAY_30.toISOString(),
          window_started_at: DAY_0.toISOString(),
          last_use_at: null,
          withdrawn: true,
          quiet_days: 30,
        },
        formerTokenStatus: 401,
        usesRecorded: 0,
      });
    },
  );

  it("resets window started_at at start when heartbeat_at is 16 minutes old and leaves started_at unchanged when heartbeat_at is 14 minutes old", async () => {
    vi.setSystemTime(START_NOW);

    const staleBody = await startAndReadWindow(
      new Date(START_NOW.getTime() - 16 * MINUTE_MS),
    );
    const freshBody = await startAndReadWindow(
      new Date(START_NOW.getTime() - 14 * MINUTE_MS),
    );

    expect({
      staleStartedAt: staleBody.window_started_at,
      freshStartedAt: freshBody.window_started_at,
    }).toEqual({
      staleStartedAt: START_NOW.toISOString(),
      freshStartedAt: DAY_0.toISOString(),
    });
  });
});

async function startAndReadWindow(heartbeatAt: Date) {
  const { server } = createReadinessServer({
    window: { started_at: DAY_0, heartbeat_at: heartbeatAt },
    uses: [],
  });

  try {
    await server.start();

    const res = await getReadiness(server, ADMIN_DB_TOKEN);

    return JSON.parse(res.payload) as Record<string, unknown>;
  } finally {
    await server.stop();
  }
}

async function getReadiness(
  server: ReturnType<typeof buildServer>,
  token: string,
) {
  return server.inject({
    method: "GET",
    url: "/api/shared-token/readiness",
    headers: { authorization: `Bearer ${token}` },
  });
}

function createReadinessServer(initial: {
  window: WindowState;
  uses: UseRecord[];
}) {
  const pool = makePool();
  const fakeDb: FakeDb = {
    windowState: { ...initial.window },
    uses: [...initial.uses],
    adminHash: sha256(ADMIN_DB_TOKEN),
    readerHash: sha256(READER_DB_TOKEN),
  };

  pool.query.mockImplementation(
    async (rawSql: string, params: unknown[] = []) =>
      answerQuery(fakeDb, String(rawSql), params),
  );

  return {
    server: buildServer(() => pool as never),
    windowState: fakeDb.windowState,
    uses: fakeDb.uses,
  };
}

interface FakeDb {
  windowState: WindowState;
  uses: UseRecord[];
  adminHash: string;
  readerHash: string;
}

function answerQuery(fakeDb: FakeDb, sql: string, params: unknown[]) {
  return (
    answerWrite(fakeDb, sql, params) ??
    answerSelect(fakeDb, sql) ?? { rows: [] }
  );
}

function answerWrite(fakeDb: FakeDb, sql: string, params: unknown[]) {
  const { windowState, uses, adminHash, readerHash } = fakeDb;

  if (sql.includes("UPDATE pipeline.api_tokens SET last_used")) {
    return { rows: dbTokenRows(hashParam(params), adminHash, readerHash) };
  }

  if (/insert\s+into\s+lore\.shared_token_uses\b/i.test(sql)) {
    uses.push(parseInsertedUse(sql, params));

    return { rows: [], rowCount: 1 };
  }

  if (/update\s+lore\.shared_token_window\b/i.test(sql)) {
    applyWindowUpdate(sql, params, windowState);

    return { rows: [{ ...windowState }], rowCount: 1 };
  }

  return null;
}

function hashParam(params: unknown[]): string {
  return String(params[0] ?? "");
}

function answerSelect({ windowState, uses }: FakeDb, sql: string) {
  if (!/select\b/i.test(sql)) {
    return null;
  }

  const readsWindow = sql.includes("lore.shared_token_window");
  const readsUses = sql.includes("lore.shared_token_uses");

  if (readsWindow && readsUses) {
    return windowWithLastUse(windowState, latestUseAt(uses));
  }

  if (readsWindow) {
    return { rows: [{ ...windowState }] };
  }

  return readsUses ? lastUseRows(latestUseAt(uses), sql) : null;
}

function windowWithLastUse(windowState: WindowState, latest: Date | null) {
  return {
    rows: [
      {
        started_at: windowState.started_at,
        heartbeat_at: windowState.heartbeat_at,
        last_use_at: latest,
        used_at: latest,
        max: latest,
      },
    ],
  };
}

function lastUseRows(latest: Date | null, sql: string) {
  if (/\bmax\s*\(/i.test(sql)) {
    return {
      rows: [{ last_use_at: latest, used_at: latest, max: latest }],
    };
  }

  return {
    rows: latest ? [{ used_at: latest, last_use_at: latest }] : [],
  };
}

function parseInsertedUse(sql: string, params: unknown[]): UseRecord {
  const now = new Date();
  const colsMatch =
    /insert\s+into\s+lore\.shared_token_uses\s*\(([^)]+)\)\s*values\s*\(([^)]+)\)/i.exec(
      sql,
    );

  if (!colsMatch) {
    return { used_at: now, caller: null };
  }

  const columns = colsMatch[1].split(",").map((c) => c.trim().toLowerCase());
  const values = colsMatch[2].split(",").map((v) => v.trim());

  const readVal = (col: string): unknown => {
    const idx = columns.indexOf(col);

    if (idx === -1) {
      return undefined;
    }

    const match = /^\$(\d+)$/.exec(values[idx] ?? "");

    return match ? params[Number(match[1]) - 1] : undefined;
  };

  const rawUsedAt = readVal("used_at");
  const rawCaller = readVal("caller");

  return {
    used_at: usedAtOf(rawUsedAt, now),
    caller: typeof rawCaller === "string" ? rawCaller : null,
  };
}

function usedAtOf(rawUsedAt: unknown, fallback: Date): Date {
  if (rawUsedAt instanceof Date) {
    return rawUsedAt;
  }

  return typeof rawUsedAt === "string" ? new Date(rawUsedAt) : fallback;
}

function applyWindowUpdate(
  sql: string,
  params: unknown[],
  windowState: WindowState,
): void {
  const setsStarted = /\bstarted_at\s*=/i.test(sql);
  const setsHeartbeat = /\bheartbeat_at\s*=/i.test(sql);
  const wherePassed = windowConditionPasses(sql, params, windowState);

  if (!wherePassed) {
    return;
  }

  if (setsStarted && startedConditionPasses(sql, params, windowState)) {
    windowState.started_at = assignedTime(sql, params, "started_at");
  }

  if (setsHeartbeat) {
    windowState.heartbeat_at = assignedTime(sql, params, "heartbeat_at");
  }
}

function windowConditionPasses(
  sql: string,
  params: unknown[],
  windowState: WindowState,
): boolean {
  const whereMatch = /\bwhere\b([\s\S]+)$/i.exec(sql);

  if (!whereMatch) {
    return true;
  }

  return heartbeatIsStale(whereMatch[1], params, windowState.heartbeat_at);
}

function startedConditionPasses(
  sql: string,
  params: unknown[],
  windowState: WindowState,
): boolean {
  const caseMatch =
    /\bstarted_at\s*=\s*case\s+when\s+([\s\S]+?)\s+then\b/i.exec(sql);

  if (!caseMatch) {
    return true;
  }

  return heartbeatIsStale(caseMatch[1], params, windowState.heartbeat_at);
}

function heartbeatIsStale(
  clause: string,
  params: unknown[],
  heartbeatAt: Date,
): boolean {
  const paramCmp = /heartbeat_at\s*(<=|<)\s*\$(\d+)/i.exec(clause);

  if (paramCmp) {
    const cutoff = new Date(String(params[Number(paramCmp[2]) - 1])).getTime();

    return paramCmp[1] === "<="
      ? heartbeatAt.getTime() <= cutoff
      : heartbeatAt.getTime() < cutoff;
  }

  const intervalCmp =
    /heartbeat_at\s*(<=|<)\s*now\(\)\s*-\s*interval\s*'(\d+)\s+minutes?'/i.exec(
      clause,
    );

  if (intervalCmp) {
    const cutoff = Date.now() - Number(intervalCmp[2]) * MINUTE_MS;

    return intervalCmp[1] === "<="
      ? heartbeatAt.getTime() <= cutoff
      : heartbeatAt.getTime() < cutoff;
  }

  return true;
}

function assignedTime(sql: string, params: unknown[], column: string): Date {
  const assignMatch = new RegExp(
    `${column}\\s*=\\s*(?:case\\s+when[\\s\\S]+?then\\s+)?(\\$\\d+|now\\(\\))`,
    "i",
  ).exec(sql);

  if (!assignMatch) {
    return new Date();
  }

  const expr = assignMatch[1];
  const paramMatch = /^\$(\d+)$/.exec(expr);

  if (!paramMatch) {
    return new Date();
  }

  const assigned = params[Number(paramMatch[1]) - 1];

  return assigned instanceof Date ? assigned : new Date(String(assigned));
}

function latestUseAt(uses: UseRecord[]): Date | null {
  if (uses.length === 0) {
    return null;
  }

  return uses.reduce(
    (latest, row) => (row.used_at > latest ? row.used_at : latest),
    uses[0].used_at,
  );
}

function dbTokenRows(tokenHash: string, adminHash: string, readerHash: string) {
  if (tokenHash !== adminHash && tokenHash !== readerHash) {
    return [];
  }

  return [
    {
      id: tokenHash === adminHash ? "tok-admin" : "tok-reader",
      scopes: tokenHash === adminHash ? ["admin"] : ["read"],
      kind: "service",
      login: null,
      displayName: null,
      avatarUrl: null,
      repos: [],
      github_repo_ids: null,
      github_id: null,
      githubRepoId: null,
      membership_checked_at: null,
      reposRefreshedAt: null,
      encryptedTokens: null,
      startedAt: DAY_0,
      expiresAt: null,
    },
  ];
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
