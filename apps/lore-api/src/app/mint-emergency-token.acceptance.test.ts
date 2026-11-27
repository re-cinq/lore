import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PgPool } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { describe, expect, it } from "vitest";
import { buildServer } from "./build-server.js";

const FIXED_NOW = new Date("2026-11-27T10:00:00.000Z");
const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;

interface InsertedTokenRow {
  id: string;
  columns: Record<string, unknown>;
}

interface EmergencyTokenResult {
  token: string;
  row: {
    id: string;
    name: string;
    scopes: string[];
    created_at: string;
    expires_at?: string | null;
  };
}

interface EmergencyTokenModule {
  mintEmergencyToken: (
    pool: PgPool,
    input: {
      operator: string;
      lifetimeHours?: number | null;
      now?: Date;
    },
  ) => Promise<EmergencyTokenResult>;
}

describe("Cluster emergency token command (FR-123, FR-127, FR-128, FR-378, FR-195)", () => {
  it.extend({
    spec: [
      "specs/machine-callers-own-credentials/spec.md#FR-123",
      "specs/machine-callers-own-credentials/spec.md#FR-127",
      "specs/machine-callers-own-credentials/spec.md#FR-128",
      "specs/machine-callers-own-credentials/spec.md#FR-378",
    ],
  })(
    "exposes a cluster CLI script in apps/lore-api/package.json and mints an admin token naming the operator that defaults to expiring four hours after minting",
    async () => {
      const { mintEmergencyToken } = await loadEmergencyTokenModule();
      const store = createTokenStore();
      const pkg = readLoreApiPackageJson();
      const cliScripts = Object.entries(pkg.scripts ?? {}).filter(([, cmd]) =>
        cmd.includes("mint-emergency-token"),
      );

      const minted = await mintEmergencyToken(store.pool, {
        operator: "alice",
        now: FIXED_NOW,
      });
      const inserted = store.inserted[0];
      const server = buildServer(() => store.pool as never);
      const authRes = await server.inject({
        method: "GET",
        url: "/api/tokens",
        headers: { authorization: `Bearer ${minted.token}` },
      });

      expect({
        hasCliScript: cliScripts.length > 0,
        createdBy: inserted?.columns.created_by,
        scopes: inserted?.columns.scopes,
        expiresAtIso: toIsoOrNull(inserted?.columns.expires_at),
        tokenHashMatches:
          inserted?.columns.token_hash ===
          createHash("sha256").update(minted.token).digest("hex"),
        authStatus: authRes.statusCode,
      }).toEqual({
        hasCliScript: true,
        createdBy: "alice",
        scopes: ["admin"],
        expiresAtIso: new Date(
          FIXED_NOW.getTime() + FOUR_HOURS_MS,
        ).toISOString(),
        tokenHashMatches: true,
        authStatus: 200,
      });
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-195",
  })(
    "refuses to mint an emergency token without an expiry or without an operator and inserts nothing",
    async () => {
      const { mintEmergencyToken } = await loadEmergencyTokenModule();
      const store = createTokenStore();

      const missingExpiry = await captureFailure(() =>
        mintEmergencyToken(store.pool, {
          operator: "alice",
          lifetimeHours: null,
          now: FIXED_NOW,
        }),
      );
      const zeroExpiry = await captureFailure(() =>
        mintEmergencyToken(store.pool, {
          operator: "alice",
          lifetimeHours: 0,
          now: FIXED_NOW,
        }),
      );
      const missingOperator = await captureFailure(() =>
        mintEmergencyToken(store.pool, {
          operator: "   ",
          now: FIXED_NOW,
        }),
      );

      expect({
        missingExpiry,
        zeroExpiry,
        missingOperator,
        insertedCount: store.inserted.length,
      }).toEqual({
        missingExpiry: true,
        zeroExpiry: true,
        missingOperator: true,
        insertedCount: 0,
      });
    },
  );
});

async function loadEmergencyTokenModule(): Promise<EmergencyTokenModule> {
  return (await import("../work/tokens/mint-emergency-token.js")) as EmergencyTokenModule;
}

async function captureFailure(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();

    return false;
  } catch {
    return true;
  }
}

function readLoreApiPackageJson(): { scripts?: Record<string, string> } {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const pkgPath = path.resolve(here, "../../package.json");

  return JSON.parse(readFileSync(pkgPath, "utf8")) as {
    scripts?: Record<string, string>;
  };
}

function toIsoOrNull(value: unknown): string | null {
  if (value instanceof Date) {
    return value.toISOString();
  }

  return typeof value === "string" ? new Date(value).toISOString() : null;
}

function createTokenStore() {
  const inserted: InsertedTokenRow[] = [];
  const pool = {
    query: (rawSql: string, params: unknown[] = []) =>
      Promise.resolve(answerQuery(inserted, String(rawSql), params)),
  } as unknown as PgPool;

  return { pool, inserted };
}

function answerQuery(
  inserted: InsertedTokenRow[],
  sql: string,
  params: unknown[],
): { rows: unknown[]; rowCount?: number } {
  if (/INSERT\s+INTO\s+pipeline\.api_tokens/i.test(sql)) {
    return insertAnswer(inserted, sql, params);
  }

  if (sql.includes("UPDATE pipeline.api_tokens SET last_used")) {
    return lookupAnswer(inserted, String(params[0] ?? ""));
  }

  if (sql.includes("FROM pipeline.api_tokens WHERE revoked_at IS NULL")) {
    return { rows: [{ total: inserted.length }] };
  }

  return { rows: [] };
}

function insertAnswer(
  inserted: InsertedTokenRow[],
  sql: string,
  params: unknown[],
): { rows: unknown[]; rowCount: number } {
  const row = recordTokenInsert(inserted.length + 1, sql, params);

  inserted.push(row);

  return {
    rows: [
      {
        id: row.id,
        name: row.columns.name,
        scopes: row.columns.scopes,
        created_at: FIXED_NOW.toISOString(),
      },
    ],
    rowCount: 1,
  };
}

function lookupAnswer(
  inserted: InsertedTokenRow[],
  hash: string,
): { rows: unknown[] } {
  return {
    rows: inserted
      .filter((row) => row.columns.token_hash === hash)
      .slice(0, 1)
      .map((matched) => ({
        id: matched.id,
        scopes: matched.columns.scopes,
        kind: matched.columns.kind ?? "service",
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
        startedAt: FIXED_NOW,
        expiresAt: matched.columns.expires_at ?? null,
      })),
  };
}

function recordTokenInsert(
  seq: number,
  sql: string,
  params: unknown[],
): InsertedTokenRow {
  const columnsMatch =
    /INSERT\s+INTO\s+pipeline\.api_tokens\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i.exec(
      sql,
    );

  enforceTrue(
    columnsMatch,
    Error,
    `expected INSERT INTO pipeline.api_tokens, got: ${sql}`,
  );
  const columnNames = columnsMatch[1].split(",").map((col) => col.trim());
  const valueTokens = columnsMatch[2].split(",").map((token) => token.trim());
  const columns: Record<string, unknown> = {};

  for (let i = 0; i < columnNames.length; i += 1) {
    columns[columnNames[i]] = resolveSqlValue(valueTokens[i], params);
  }

  return { id: `tok-emergency-${seq}`, columns };
}

function resolveSqlValue(expr: string, params: unknown[]): unknown {
  const paramMatch = /^\$(\d+)$/.exec(expr);

  if (paramMatch) {
    return params[Number(paramMatch[1]) - 1];
  }

  const literalMatch = /^'([^']*)'$/.exec(expr);

  if (literalMatch) {
    return literalMatch[1];
  }

  if (/^NULL$/i.test(expr)) {
    return null;
  }

  return expr;
}
