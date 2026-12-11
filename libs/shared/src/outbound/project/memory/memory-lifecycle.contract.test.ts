import { enforceTrue } from "../../../lib/enforce.js";

import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { PgMemoryLifecycle } from "./memory-lifecycle-pg.js";
import { probeTestDatabase, testDatabase } from "../../../lib/test-database.js";

const TEST_DB = testDatabase();
const PG_CONFIG = TEST_DB.config;

async function pgAvailable(): Promise<{ ok: boolean; why: string }> {
  let probe: Pool | undefined;

  try {
    probe = new Pool({ ...PG_CONFIG, connectionTimeoutMillis: 1000 });

    const { rows } = await probe.query<{ present: boolean }>(
      `SELECT to_regclass('memory.fact_conflicts') IS NOT NULL AS present`,
    );

    return rows[0]?.present
      ? { ok: true, why: "" }
      : {
          ok: false,
          why: "memory.fact_conflicts is absent — migrations not applied",
        };
  } catch (err) {
    return { ok: false, why: `unreachable: ${(err as Error).message}` };
  } finally {
    await probe?.end();
  }
}

const pg = await probeTestDatabase(TEST_DB, pgAvailable);
const pools: Pool[] = [];

afterAll(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

describe("the Postgres implementation is actually exercised", () => {
  it("runs the Postgres contract, or explains why it is skipped", () => {
    enforceTrue(
      !(!pg.ok && process.env.LORE_REQUIRE_PG_CONTRACT === "1"),
      Error,
      `Postgres contract required but ${pg.why}`,
    );

    expect(pg.ok || pg.why.length > 0).toBe(true);
  });
});

describe.skipIf(!pg.ok)("PgMemoryLifecycle against Postgres", () => {
  it("purges an invalidated fact that a conflict row and invalidated_by point at (#2366)", async () => {
    const pool = new Pool(PG_CONFIG);

    pools.push(pool);
    const agent = `agent-${randomUUID().slice(0, 8)}`;
    const { rows: mem } = await pool.query<{ id: string }>(
      `INSERT INTO memory.memories (agent_id, key, value) VALUES ($1, 'k', 'v') RETURNING id`,
      [agent],
    );
    const insertFact = async (validTo: string | null) =>
      (
        await pool.query<{ id: string }>(
          `INSERT INTO memory.facts (memory_id, fact_text, valid_to)
           VALUES ($1, $2, ${validTo}) RETURNING id`,
          [mem[0]!.id, `fact ${randomUUID()}`],
        )
      ).rows[0]!.id;
    const oldId = await insertFact("now() - interval '90 days'");
    const newId = await insertFact(null);

    await pool.query(
      `INSERT INTO memory.fact_conflicts (old_fact_id, new_fact_id, similarity) VALUES ($1, $2, 0.95)`,
      [oldId, newId],
    );
    await pool.query(
      `UPDATE memory.facts SET invalidated_by = $1 WHERE id = $2`,
      [newId, oldId],
    );
    await pool.query(
      `UPDATE memory.facts SET invalidated_by = $1 WHERE id = $2`,
      [oldId, newId],
    );

    const deleted = await new PgMemoryLifecycle(
      pool as never,
    ).deleteOldestInvalidatedFacts(agent, 10, 30);

    const { rows: left } = await pool.query<{ id: string }>(
      `SELECT id FROM memory.facts WHERE id = ANY($1)`,
      [[oldId, newId]],
    );
    const { rows: conflicts } = await pool.query(
      `SELECT 1 FROM memory.fact_conflicts WHERE old_fact_id = $1`,
      [oldId],
    );

    expect({
      deleted,
      left: left.map((r) => r.id),
      conflicts: conflicts.length,
    }).toEqual({ deleted: 1, left: [newId], conflicts: 0 });
  });

  it("ages every unretrieved live fact to stale across passes and leaves the others alone", async () => {
    const pool = new Pool(PG_CONFIG);

    pools.push(pool);
    const { rows: mem } = await pool.query<{ id: string }>(
      `INSERT INTO memory.memories (agent_id, key, value) VALUES ($1, 'k', 'v') RETURNING id`,
      [`agent-${randomUUID().slice(0, 8)}`],
    );
    const insertFact = async (label: string, columns: string) =>
      (
        await pool.query<{ id: string; label: string }>(
          `INSERT INTO memory.facts (memory_id, fact_text, created_at, valid_to, last_retrieved_at, confidence)
           SELECT $1, $2, ${columns}
           RETURNING id, $3::text AS label`,
          [mem[0]!.id, `fact ${randomUUID()}`, label],
        )
      ).rows[0]!;
    const old = "now() - interval '40 days'";
    const facts = [
      ...(await Promise.all(
        [1, 2, 3, 4, 5].map(() =>
          insertFact("due", `${old}, NULL, NULL, 'observed'`),
        ),
      )),
      await insertFact("inferred-due", `${old}, NULL, NULL, 'inferred'`),
      await insertFact("verified", `${old}, NULL, NULL, 'verified'`),
      await insertFact("invalidated", `${old}, now(), NULL, 'observed'`),
      await insertFact("retrieved", `${old}, NULL, now(), 'observed'`),
      await insertFact("young", `now(), NULL, NULL, 'observed'`),
    ];

    await new PgMemoryLifecycle(pool as never).transitionStaleFacts();

    const { rows } = await pool.query<{ id: string; confidence: string }>(
      `SELECT id, confidence FROM memory.facts WHERE id = ANY($1)`,
      [facts.map((f) => f.id)],
    );
    const tierOf = new Map(rows.map((r) => [r.id, r.confidence]));

    expect(
      facts.map((f) => `${f.label}:${tierOf.get(f.id) ?? "missing"}`),
    ).toEqual([
      "due:stale",
      "due:stale",
      "due:stale",
      "due:stale",
      "due:stale",
      "inferred-due:stale",
      "verified:verified",
      "invalidated:observed",
      "retrieved:observed",
      "young:observed",
    ]);
  });
});
