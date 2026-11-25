import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../app/build-server.js";
import { resolvePrincipal } from "./auth.js";

interface RecordedUse {
  used_at: Date;
  caller: string | null;
}

const DB_TOKEN = "db-service-token-1";
const SESSION_TOKEN = "user-session-token-1";
const BASE_NOW_MS = Date.parse("2026-11-25T10:00:00.000Z");

const ORIGINAL_ENV = { ...process.env };

let step = 0;
let fixedNow = new Date(BASE_NOW_MS);

describe("recording uses of the environment shared admin token (FR-120, FR-406)", () => {
  beforeEach(() => {
    fixedNow = new Date(BASE_NOW_MS + step++ * 120_000);
    vi.useFakeTimers({ now: fixedNow, toFake: ["Date"] });
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...ORIGINAL_ENV };
  });

  it("writes one row with time and User-Agent when accepting the environment token and writes nothing for database or session tokens", async () => {
    const { server, recordedUses } = createTrackingServer();

    const envRes = await putInboxState(
      server,
      "item-env",
      LEGACY_TOKEN,
      "lore-cli/1.2.3",
    );
    const dbRes = await putInboxState(
      server,
      "item-db",
      DB_TOKEN,
      "ci-runner/1.0",
    );
    const sessionRes = await putInboxState(
      server,
      "item-session",
      SESSION_TOKEN,
      "vscode/0.5.0",
    );

    await resolvePrincipal(
      createTrackingServer(recordedUses).pool as never,
      LEGACY_TOKEN,
    );

    expect([
      envRes.statusCode,
      dbRes.statusCode,
      sessionRes.statusCode,
    ]).toEqual([200, 200, 200]);
    expect(recordedUses).toEqual([
      { used_at: fixedNow, caller: "lore-cli/1.2.3" },
      { used_at: fixedNow, caller: null },
    ]);
  });

  it("answers 503 shared_token_use_unrecorded and skips the route handler when recording the environment token use fails", async () => {
    const { server, inboxWrites } = createFailingInsertServer();

    const res = await putInboxState(
      server,
      "item-fail",
      LEGACY_TOKEN,
      "lore-cli/1.2.3",
    );

    expect({
      statusCode: res.statusCode,
      body: JSON.parse(res.payload),
      inboxWrites: inboxWrites.length,
    }).toEqual({
      statusCode: 503,
      body: { error: "shared_token_use_unrecorded" },
      inboxWrites: 0,
    });
  });
});

async function putInboxState(
  server: ReturnType<typeof buildServer>,
  itemId: string,
  token: string,
  userAgent: string,
) {
  return server.inject({
    method: "PUT",
    url: `/api/inbox/items/${itemId}/state`,
    headers: {
      authorization: `Bearer ${token}`,
      "user-agent": userAgent,
    },
    payload: { person: "octocat", handled: true },
  });
}

function createTrackingServer(
  recordedUses: RecordedUse[] = [],
  inboxWrites: unknown[] = [],
) {
  const pool = makePool();
  const dbTokenHash = sha256(DB_TOKEN);
  const sessionTokenHash = sha256(SESSION_TOKEN);

  pool.query.mockImplementation(
    async (rawSql: string, params: unknown[] = []) => {
      const sql = String(rawSql);

      if (/insert\s+into\s+lore\.shared_token_uses\b/i.test(sql)) {
        recordedUses.push(extractInsertedUse(sql, params, fixedNow));

        return { rows: [], rowCount: 1 };
      }

      if (/insert\s+into\s+lore\.inbox_item_state\b/i.test(sql)) {
        inboxWrites.push(params);

        return { rows: [], rowCount: 1 };
      }

      if (sql.includes("UPDATE pipeline.api_tokens SET last_used")) {
        return {
          rows: tokenRowsFor(
            String(params[0] ?? ""),
            dbTokenHash,
            sessionTokenHash,
            fixedNow,
          ),
        };
      }

      return { rows: [] };
    },
  );

  return {
    pool,
    server: buildServer(() => pool as never),
    recordedUses,
    inboxWrites,
  };
}

function createFailingInsertServer() {
  const inboxWrites: unknown[] = [];
  const pool = makePool();

  pool.query.mockImplementation(
    async (rawSql: string, params: unknown[] = []) => {
      const sql = String(rawSql);

      enforceTrue(
        !/insert\s+into\s+lore\.shared_token_uses\b/i.test(sql),
        Error,
        "shared_token_uses insert failed",
      );

      if (/insert\s+into\s+lore\.inbox_item_state\b/i.test(sql)) {
        inboxWrites.push(params);

        return { rows: [], rowCount: 1 };
      }

      return { rows: [] };
    },
  );

  return {
    server: buildServer(() => pool as never),
    inboxWrites,
  };
}

function extractInsertedUse(
  sql: string,
  params: unknown[],
  now: Date,
): RecordedUse {
  const colsMatch =
    /insert\s+into\s+lore\.shared_token_uses\s*\(([^)]+)\)\s*values\s*\(([^)]+)\)/i.exec(
      sql,
    );

  if (!colsMatch) {
    return {
      used_at: now,
      caller: typeof params[0] === "string" ? params[0] : null,
    };
  }

  const columns = colsMatch[1].split(",").map((c) => c.trim().toLowerCase());
  const values = colsMatch[2].split(",").map((v) => v.trim());

  const valueFor = (column: string): unknown => {
    const idx = columns.indexOf(column);

    if (idx === -1) {
      return undefined;
    }

    const expr = values[idx] ?? "";
    const paramMatch = /^\$(\d+)$/.exec(expr);

    if (paramMatch) {
      return params[Number(paramMatch[1]) - 1];
    }

    if (/^null$/i.test(expr)) {
      return null;
    }

    return undefined;
  };

  const rawUsedAt = valueFor("used_at");
  const rawCaller = valueFor("caller");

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

function tokenRowsFor(
  tokenHash: string,
  dbTokenHash: string,
  sessionTokenHash: string,
  now: Date,
) {
  if (tokenHash === dbTokenHash) {
    return [
      {
        id: "tok-db",
        scopes: ["write"],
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
        startedAt: now,
        expiresAt: null,
      },
    ];
  }

  if (tokenHash === sessionTokenHash) {
    return [
      {
        id: "tok-session",
        scopes: ["write"],
        kind: "user",
        login: "octocat",
        displayName: "Octocat",
        avatarUrl: null,
        repos: [],
        github_repo_ids: [],
        github_id: 42,
        githubRepoId: null,
        membership_checked_at: now,
        reposRefreshedAt: now,
        encryptedTokens: null,
        startedAt: now,
        expiresAt: null,
      },
    ];
  }

  return [];
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
