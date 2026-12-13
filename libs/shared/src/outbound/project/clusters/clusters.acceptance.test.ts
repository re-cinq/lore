import { afterAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { ClusterSchema, type Cluster } from "../../../domain/models/cluster.js";
import { probeTestDatabase, testDatabase } from "../../../lib/test-database.js";
import { InMemoryClusters } from "./clusters-memory.js";
import { PgClusters } from "./clusters-pg.js";
import type { ClustersPort } from "./clusters-port.js";

const FLOOR_A = "https://floor-a.test";
const FLOOR_B = "https://floor-b.test";
const CREATED_AT = new Date("2026-12-13T10:00:00.000Z");

const TEST_DB = testDatabase();

async function pgAvailable(): Promise<{ ok: boolean; why: string }> {
  const probe = new Pool({ ...TEST_DB.config, connectionTimeoutMillis: 1000 });

  try {
    const { rows } = await probe.query<{ present: boolean }>(
      `SELECT to_regclass('lore.clusters') IS NOT NULL AS present`,
    );

    return rows[0]?.present
      ? { ok: true, why: "" }
      : {
          ok: false,
          why: "lore.clusters is absent: migrations not applied",
        };
  } catch (err) {
    return { ok: false, why: `unreachable: ${(err as Error).message}` };
  } finally {
    await probe.end();
  }
}

const pg = await probeTestDatabase(TEST_DB, pgAvailable);
const pools: Pool[] = [];

afterAll(async () => {
  if (pg.ok) {
    const cleanup = new Pool(TEST_DB.config);

    await cleanup.query(
      `DELETE FROM lore.clusters WHERE floor_url IN ($1, $2)`,
      [FLOOR_A, FLOOR_B],
    );
    await cleanup.end();
  }

  await Promise.all(pools.map((pool) => pool.end()));
});

describe("the clusters Postgres adapter is actually exercised", () => {
  it(
    pg.ok
      ? "runs against a migrated Postgres"
      : `SKIPPED, ${pg.why} (the double alone proves nothing about the SQL)`,
    () => {
      expect(pg.ok || process.env.LORE_REQUIRE_PG_CONTRACT !== "1").toBe(true);
    },
  );
});

function contract(name: string, create: () => Promise<ClustersPort>): void {
  describe(`ClustersPort contract (${name})`, () => {
    it("inserts a cluster row, lists it, and finds it by id while returning null for an unknown id", async () => {
      const clusters = await create();
      const row = ClusterSchema.parse({
        floorUrl: FLOOR_A,
        id: "gpu-box",
        createdBy: "alice",
        createdAt: CREATED_AT,
      });

      await clusters.insert(row);

      const expected = {
        floorUrl: FLOOR_A,
        id: "gpu-box",
        createdBy: "alice",
        createdAt: expect.any(Date),
      };

      expect(sortClusters(await clusters.list())).toEqual([expected]);
      expect(await clusters.find("gpu-box")).toEqual(expected);
      expect(await clusters.find("missing-cluster")).toBeNull();
    });

    it("inserts idempotently when the same (floorUrl, id) key is inserted twice", async () => {
      const clusters = await create();
      const row: Cluster = {
        floorUrl: FLOOR_A,
        id: "gpu-box",
        createdBy: "alice",
        createdAt: CREATED_AT,
      };

      await clusters.insert(row);
      await clusters.insert(row);

      expect(sortClusters(await clusters.list())).toEqual([
        {
          floorUrl: FLOOR_A,
          id: "gpu-box",
          createdBy: "alice",
          createdAt: expect.any(Date),
        },
      ]);
    });

    it("keeps the first creator when another caller inserts the same (floorUrl, id) key", async () => {
      const clusters = await create();

      await clusters.insert({
        floorUrl: FLOOR_A,
        id: "gpu-box",
        createdBy: "alice",
        createdAt: CREATED_AT,
      });
      await clusters.insert({
        floorUrl: FLOOR_A,
        id: "gpu-box",
        createdBy: "mallory",
        createdAt: new Date("2026-12-14T10:00:00.000Z"),
      });

      expect(await clusters.list()).toEqual([
        {
          floorUrl: FLOOR_A,
          id: "gpu-box",
          createdBy: "alice",
          createdAt: CREATED_AT,
        },
      ]);
    });

    it("removes nothing when the id exists only on another floor", async () => {
      const clusters = await create();

      await clusters.insert({
        floorUrl: FLOOR_A,
        id: "gpu-box",
        createdBy: "alice",
        createdAt: CREATED_AT,
      });
      await clusters.remove(FLOOR_B, "gpu-box");

      expect(await clusters.find("gpu-box")).toEqual({
        floorUrl: FLOOR_A,
        id: "gpu-box",
        createdBy: "alice",
        createdAt: CREATED_AT,
      });
    });

    it("keeps one row per (floorUrl, id) across two floors and removes only the named pair", async () => {
      const clusters = await create();

      await clusters.insert({
        floorUrl: FLOOR_A,
        id: "shared-id",
        createdBy: "alice",
        createdAt: CREATED_AT,
      });
      await clusters.insert({
        floorUrl: FLOOR_B,
        id: "shared-id",
        createdBy: "bob",
        createdAt: CREATED_AT,
      });

      expect(sortClusters(await clusters.list())).toEqual([
        {
          floorUrl: FLOOR_A,
          id: "shared-id",
          createdBy: "alice",
          createdAt: expect.any(Date),
        },
        {
          floorUrl: FLOOR_B,
          id: "shared-id",
          createdBy: "bob",
          createdAt: expect.any(Date),
        },
      ]);

      await clusters.remove(FLOOR_A, "shared-id");

      expect(sortClusters(await clusters.list())).toEqual([
        {
          floorUrl: FLOOR_B,
          id: "shared-id",
          createdBy: "bob",
          createdAt: expect.any(Date),
        },
      ]);
      expect(await clusters.find("shared-id")).toEqual({
        floorUrl: FLOOR_B,
        id: "shared-id",
        createdBy: "bob",
        createdAt: expect.any(Date),
      });
    });
  });
}

function sortClusters(rows: Cluster[]): Cluster[] {
  return [...rows].sort((a, b) =>
    `${a.floorUrl}/${a.id}`.localeCompare(`${b.floorUrl}/${b.id}`),
  );
}

describe("ClusterSchema", () => {
  const valid = {
    floorUrl: FLOOR_A,
    id: "gpu-box",
    createdBy: "alice",
    createdAt: CREATED_AT,
  };

  it.each([
    ["floorUrl missing", { ...valid, floorUrl: undefined }],
    ["id missing", { ...valid, id: undefined }],
    ["createdBy missing", { ...valid, createdBy: undefined }],
    ["id of the wrong type", { ...valid, id: 42 }],
    ["createdAt not a date", { ...valid, createdAt: "yesterday" }],
  ])("refuses a row with %s", (_why, row) => {
    expect(ClusterSchema.safeParse(row).success).toBe(false);
  });
});

contract("memory", async () => new InMemoryClusters());

if (pg.ok) {
  const pool = new Pool(TEST_DB.config);

  pools.push(pool);
  contract("postgres", async () => {
    await pool.query(`DELETE FROM lore.clusters WHERE floor_url IN ($1, $2)`, [
      FLOOR_A,
      FLOOR_B,
    ]);

    return new PgClusters(pool);
  });
}
