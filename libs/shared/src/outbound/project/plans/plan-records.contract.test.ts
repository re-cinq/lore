import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import type { PlanMeta } from "@re-cinq/planning-document";
import { enforceTrue } from "../../../lib/enforce.js";
import { probeTestDatabase, testDatabase } from "../../../lib/test-database.js";
import { InMemoryPlanRecords } from "./plan-records-memory.js";
import { PgPlanRecords } from "./plan-records-pg.js";
import type { PlanRecords } from "./plan-records-port.js";

const TEST_DB = testDatabase();

async function pgAvailable(): Promise<{ ok: boolean; why: string }> {
  const probe = new Pool({ ...TEST_DB.config, connectionTimeoutMillis: 1000 });

  try {
    const { rows } = await probe.query<{ present: boolean }>(
      `SELECT to_regclass('lore.plans') IS NOT NULL AS present`,
    );

    return rows[0]?.present
      ? { ok: true, why: "" }
      : { ok: false, why: "lore.plans is absent — schema not applied" };
  } catch (err) {
    return { ok: false, why: `unreachable: ${(err as Error).message}` };
  } finally {
    await probe.end();
  }
}

const pg = await probeTestDatabase(TEST_DB, pgAvailable);
const pools: Pool[] = [];

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
});

describe("the Postgres plan records contract is actually exercised", () => {
  it("runs the Postgres contract, or explains why it is skipped", () => {
    enforceTrue(
      !(!pg.ok && process.env.LORE_REQUIRE_PG_CONTRACT === "1"),
      Error,
      `Postgres contract required but ${pg.why}`,
    );

    expect(pg.ok || pg.why.length > 0).toBe(true);
  });
});

interface Seeded {
  records: PlanRecords;
  seed: (repo: string, title: string, updatedAt: string) => Promise<string>;
}

function contract(name: string, make: () => Seeded) {
  describe(`PlanRecords (${name})`, () => {
    const newRepo = () => `test-plans/${randomUUID().slice(0, 8)}`;

    it("lists a repository's plans newest first, and no other repository's", async () => {
      const { records, seed } = make();
      const repo = newRepo();
      const older = await seed(repo, "older", "2026-12-01T10:00:00.000Z");
      const newer = await seed(repo, "newer", "2026-12-02T10:00:00.000Z");

      await seed(newRepo(), "elsewhere", "2026-12-03T10:00:00.000Z");

      expect((await records.list(repo)).map(({ id }) => id)).toEqual([
        newer,
        older,
      ]);
    });

    it("answers a plan by id with its repository and title", async () => {
      const { records, seed } = make();
      const repo = newRepo();
      const id = await seed(repo, "Search", "2026-12-01T10:00:00.000Z");

      expect(await records.get(id)).toMatchObject({
        id,
        repo,
        title: "Search",
      });
    });

    it("answers null for a plan id nothing holds, and for not-a-uuid", async () => {
      const { records } = make();

      expect([
        await records.get(randomUUID()),
        await records.get("not-a-uuid"),
      ]).toEqual([null, null]);
    });

    it("deletes a plan and keeps the repository's other plan", async () => {
      const { records, seed } = make();
      const repo = newRepo();
      const gone = await seed(repo, "gone", "2026-12-01T10:00:00.000Z");
      const kept = await seed(repo, "kept", "2026-12-02T10:00:00.000Z");

      await records.delete(gone);
      await records.delete("not-a-uuid");

      expect((await records.list(repo)).map(({ id }) => id)).toEqual([kept]);
    });
  });
}

contract("in-memory", () => {
  const records = new InMemoryPlanRecords();

  return {
    records,
    seed: async (repo, title, updatedAt) => {
      const id = randomUUID();
      const plan: PlanMeta = {
        schemaVersion: 1,
        id,
        repo,
        type: "feature",
        templateVersion: 1,
        title,
        status: "draft",
        approval: null,
        version: 0,
        createdBy: "gedaiu",
        updatedAt,
      };

      records.plans.push(plan);

      return id;
    },
  };
});

if (pg.ok) {
  contract("postgres", () => {
    const pool = new Pool(TEST_DB.config);

    pools.push(pool);

    return {
      records: new PgPlanRecords(pool),
      seed: async (repo, title, updatedAt) => {
        const { rows } = await pool.query<{ id: string }>(
          `INSERT INTO lore.plans (repo, title, type, created_by, updated_at)
             VALUES ($1, $2, 'feature', 'gedaiu', $3) RETURNING id`,
          [repo, title, updatedAt],
        );

        return rows[0].id;
      },
    };
  });
}

afterAll(async () => {
  if (!pg.ok) {
    return;
  }
  const pool = new Pool(TEST_DB.config);

  await pool.query("DELETE FROM lore.plans WHERE repo LIKE 'test-plans/%'");
  await pool.end();
});
