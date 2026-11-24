import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { API_TOKEN_COLUMNS } from "@re-cinq/lore-shared/models/api-token.js";
import type { PgPool } from "@re-cinq/lore-shared";
import { describe, expect, it } from "vitest";
import { mintApiToken } from "./mint-token.js";

interface InsertedTokenRow {
  id: string;
  columns: Record<string, unknown>;
}

describe("Minted token release-kind mark (FR-062)", () => {
  it("records a non-empty release_kind mark on minted service and user tokens and exposes releaseKind on API_TOKEN_COLUMNS", async () => {
    const store = createInsertCapturingPool();

    await mintApiToken(store.pool, {
      name: "operator-pat",
      scopes: ["read"],
      createdBy: "alice",
      expiresAt: null,
      kind: "service",
      user: {
        login: "alice",
        displayName: "Alice",
        avatarUrl: "",
        repos: [],
        githubId: 4242,
      },
    });
    await mintApiToken(store.pool, {
      name: "web-ui session alice",
      scopes: ["read", "write", "admin"],
      createdBy: "alice",
      expiresAt: new Date("2026-11-24T18:00:00.000Z"),
      kind: "user",
      user: {
        login: "alice",
        displayName: "Alice",
        avatarUrl: "",
        repos: ["acme/app"],
        repoIds: ["101"],
        githubId: 4242,
        generation: 1,
      },
    });

    const serviceMark = store.inserted[0]?.columns.release_kind;
    const userMark = store.inserted[1]?.columns.release_kind;

    expect(summarizeMarks(serviceMark, userMark)).toEqual({
      mappedColumn: "release_kind",
      serviceHasNonEmptyMark: true,
      userHasNonEmptyMark: true,
      marksMatch: true,
    });
  });
});

function summarizeMarks(serviceMark: unknown, userMark: unknown) {
  const mappedColumn = (API_TOKEN_COLUMNS as Record<string, string>)
    .releaseKind;
  const serviceOk = isNonEmptyString(serviceMark);
  const userOk = isNonEmptyString(userMark);

  return {
    mappedColumn,
    serviceHasNonEmptyMark: serviceOk,
    userHasNonEmptyMark: userOk,
    marksMatch: serviceOk && serviceMark === userMark,
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function createInsertCapturingPool() {
  const inserted: InsertedTokenRow[] = [];
  const pool = {
    query: (sql: string, params: unknown[] = []) => {
      const row = recordTokenInsert(inserted.length + 1, sql, params);

      inserted.push(row);

      return Promise.resolve({
        rows: [
          {
            id: row.id,
            name: row.columns.name,
            scopes: row.columns.scopes,
            created_at: "2026-11-24T10:00:00.000Z",
          },
        ],
        rowCount: 1,
      });
    },
  } as unknown as PgPool;

  return { pool, inserted };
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

  return { id: `tok-${seq}`, columns };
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
