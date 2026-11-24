import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createProject } from "./project-factory.js";
import type { DgraphClientPort } from "../../memory-store.js";
import { probeTestDatabase, testDatabase } from "../../../lib/test-database.js";

const TEST_DB = testDatabase();
const PG_CONFIG = TEST_DB.config;

async function pgMigrated(): Promise<{ ok: boolean; why: string }> {
  const probe = new Pool({ ...PG_CONFIG, connectionTimeoutMillis: 1000 });

  try {
    const { rows } = await probe.query<{ present: boolean }>(
      `SELECT to_regclass('lore.repos') IS NOT NULL AS present`,
    );

    return rows[0]?.present
      ? { ok: true, why: "" }
      : { ok: false, why: "lore.repos is absent, schema not applied" };
  } catch (err) {
    return { ok: false, why: `unreachable: ${(err as Error).message}` };
  } finally {
    await probe.end();
  }
}

const pg = await probeTestDatabase(TEST_DB, pgMigrated);
const reachable = pg.ok;

describe("the live Postgres Project is actually exercised", () => {
  it(pg.ok ? "runs against Postgres" : `SKIPPED — ${pg.why}`, () => {
    expect(pg.ok || process.env.LORE_REQUIRE_PG_CONTRACT !== "1").toBe(true);
  });
});
const noDgraph = {} as DgraphClientPort;

describe.skipIf(!reachable)("Project (live Postgres)", () => {
  const pool = new Pool(PG_CONFIG);
  const fullName = `lore-smoke/repo-${randomUUID()}`;

  afterAll(async () => {
    await pool.query("DELETE FROM lore.repos WHERE full_name = $1", [fullName]);
    await pool.end();
  });

  it("reads settings, queries tasks, and reads the graph through a real connection", async () => {
    await pool.query(
      `INSERT INTO lore.repos (owner, name, full_name, settings)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [
        "lore-smoke",
        fullName.split("/")[1],
        fullName,
        JSON.stringify({ trust: { level: "tests" } }),
      ],
    );
    const project = await createProject(fullName, pool, noDgraph, {});

    const settings = await project.settings.rawSettings();
    const pending = await project.tasks.pendingTasks();
    const graph = await project.knowledge.queryLiveGraph();

    expect(settings).toEqual({ trust: { level: "tests" } });
    expect(Array.isArray(pending)).toBe(true);
    expect(Array.isArray(graph)).toBe(true);
  });
});
