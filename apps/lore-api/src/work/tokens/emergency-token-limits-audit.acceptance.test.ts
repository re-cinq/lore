import type { PgPool } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { describe, expect, it } from "vitest";
import { mintEmergencyToken } from "./mint-emergency-token.js";

const FIXED_NOW = new Date("2026-11-27T10:00:00.000Z");

interface RecordedAuditRow {
  columns: Record<string, unknown>;
}

interface TokenStore {
  pool: PgPool;
  tokenInserts: number;
  auditRows: RecordedAuditRow[];
}

describe("Emergency token lifetime ceiling and audit log (FR-377, FR-129)", () => {
  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-377",
  })(
    "accepts a 24-hour emergency token lifetime and refuses lifetimes longer than 24 hours without inserting a token or audit row",
    async () => {
      const store = createTokenStore();
      const outcome24 = await mintOutcome(store.pool, 24);
      const auditsBeforeRefusal = store.auditRows.length;
      const outcome25 = await mintOutcome(store.pool, 25);
      const outcome245 = await mintOutcome(store.pool, 24.5);

      expect({
        outcome24,
        outcome25,
        outcome245,
        tokenInserts: store.tokenInserts,
        auditInsertsOnRefusal: store.auditRows.length - auditsBeforeRefusal,
      }).toEqual({
        outcome24: "minted",
        outcome25: "refused",
        outcome245: "refused",
        tokenInserts: 1,
        auditInsertsOnRefusal: 0,
      });
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-129",
  })(
    "records the minting of an emergency token in pipeline.audit_log naming the operator, and records nothing when minting is refused",
    async () => {
      const store = createTokenStore();

      await mintEmergencyToken(store.pool, {
        operator: "alice",
        lifetimeHours: 4,
        now: FIXED_NOW,
      });

      const firstAudit = store.auditRows[0]?.columns ?? {};
      const refusedOutcome = await mintEmergencyToken(store.pool, {
        operator: "   ",
        lifetimeHours: 4,
        now: FIXED_NOW,
      }).then(
        () => "minted",
        () => "refused",
      );

      expect({
        auditRowCount: store.auditRows.length,
        hasEventType:
          typeof firstAudit.event_type === "string" &&
          firstAudit.event_type.trim() !== "",
        namesOperator: auditRowNamesOperator(firstAudit, "alice"),
        refusedOutcome,
      }).toEqual({
        auditRowCount: 1,
        hasEventType: true,
        namesOperator: true,
        refusedOutcome: "refused",
      });
    },
  );
});

describe("Emergency token audit write that fails (FR-129)", () => {
  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-129",
  })(
    "refuses to hand out the emergency token when its audit row cannot be written",
    async () => {
      const store = createTokenStore();
      const answer = store.pool.query.bind(store.pool) as (
        sql: string,
        params?: unknown[],
      ) => Promise<unknown>;

      store.pool = {
        query: (rawSql: string, params: unknown[] = []) =>
          /INSERT\s+INTO\s+pipeline\.audit_log/i.test(String(rawSql))
            ? Promise.reject(new Error("audit_log unavailable"))
            : answer(rawSql, params),
      } as unknown as PgPool;

      const outcome = await mintOutcome(store.pool, 4);

      expect({ outcome, auditRows: store.auditRows.length }).toEqual({
        outcome: "refused",
        auditRows: 0,
      });
    },
  );
});

async function mintOutcome(
  pool: PgPool,
  lifetimeHours: number,
): Promise<string> {
  return mintEmergencyToken(pool, {
    operator: "alice",
    lifetimeHours,
    now: FIXED_NOW,
  }).then(
    () => "minted",
    () => "refused",
  );
}

function auditRowNamesOperator(
  columns: Record<string, unknown>,
  operator: string,
): boolean {
  if (columns.actor === operator) {
    return true;
  }

  return JSON.stringify(columns.payload ?? "").includes(operator);
}

function createTokenStore(): TokenStore {
  const store: TokenStore = {
    pool: null as unknown as PgPool,
    tokenInserts: 0,
    auditRows: [],
  };

  store.pool = {
    query: (rawSql: string, params: unknown[] = []) =>
      Promise.resolve(answerQuery(store, String(rawSql), params)),
  } as unknown as PgPool;

  return store;
}

function answerQuery(
  store: TokenStore,
  sql: string,
  params: unknown[],
): { rows: unknown[]; rowCount: number } {
  if (/INSERT\s+INTO\s+pipeline\.api_tokens/i.test(sql)) {
    store.tokenInserts += 1;

    return {
      rows: [
        {
          id: `tok-emergency-${store.tokenInserts}`,
          name: String(params[0] ?? ""),
          scopes: ["admin"],
          created_at: FIXED_NOW.toISOString(),
        },
      ],
      rowCount: 1,
    };
  }

  if (/INSERT\s+INTO\s+pipeline\.audit_log/i.test(sql)) {
    store.auditRows.push({ columns: parseInsertColumns(sql, params) });

    return { rows: [], rowCount: 1 };
  }

  return { rows: [], rowCount: 0 };
}

function parseInsertColumns(
  sql: string,
  params: unknown[],
): Record<string, unknown> {
  const match =
    /INSERT\s+INTO\s+pipeline\.audit_log\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i.exec(
      sql,
    );

  enforceTrue(
    match,
    Error,
    `expected INSERT INTO pipeline.audit_log, got: ${sql}`,
  );
  const columnNames = match[1].split(",").map((col) => col.trim());
  const valueTokens = match[2].split(",").map((token) => token.trim());
  const columns: Record<string, unknown> = {};

  for (let i = 0; i < columnNames.length; i += 1) {
    columns[columnNames[i]] = resolveSqlValue(valueTokens[i], params);
  }

  return columns;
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
