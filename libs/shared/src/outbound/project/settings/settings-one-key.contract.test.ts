import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { enforceTrue } from "../../../lib/enforce.js";
import { InMemorySettings } from "./settings-memory.js";
import { PgSettings } from "./settings-pg.js";
import type { SettingsPort } from "./settings-port.js";
import { probeTestDatabase, testDatabase } from "../../../lib/test-database.js";

const TEST_DB = testDatabase();
const PG_CONFIG = TEST_DB.config;

async function pgAvailable(): Promise<{ ok: boolean; why: string }> {
  let probe: Pool | undefined;

  try {
    probe = new Pool({ ...PG_CONFIG, connectionTimeoutMillis: 1000 });

    const { rows } = await probe.query<{ present: boolean }>(
      `SELECT to_regclass('lore.repos') IS NOT NULL AS present`,
    );

    return rows[0]?.present
      ? { ok: true, why: "" }
      : { ok: false, why: "lore.repos is absent — schema not applied" };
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

describe("the Postgres one-key settings write contract is actually exercised", () => {
  it("runs the Postgres contract, or explains why it is skipped", () => {
    enforceTrue(
      !(!pg.ok && process.env.LORE_REQUIRE_PG_CONTRACT === "1"),
      Error,
      `Postgres contract required but ${pg.why}`,
    );

    expect(pg.ok || pg.why.length > 0).toBe(true);
  });
});

type Seed = (repo: string, settings: unknown) => Promise<void>;

function contract(
  name: string,
  make: () => { port: SettingsPort; seed: Seed },
) {
  describe(`SettingsPort one-key settings write (${name})`, () => {
    const newRepo = () => `test-one-key/${randomUUID().slice(0, 8)}`;

    it("sets trust and keeps the utopia block another writer changed after trust was read", async () => {
      const { port, seed } = make();
      const repo = newRepo();

      await seed(repo, {
        trust: { level: "docs" },
        utopia: { kb_id: "kb-1", edge_relations: { covers: "draining" } },
      });
      const read = await port.rawSettings(repo);

      await seed(repo, {
        trust: { level: "docs" },
        utopia: { kb_id: "kb-1", edge_relations: { covers: "writing" } },
      });
      await port.setSetting(repo, "trust", {
        ...(read?.trust as object),
        successful_tasks: 1,
      });

      expect(await port.rawSettings(repo)).toEqual({
        trust: { level: "docs", successful_tasks: 1 },
        utopia: { kb_id: "kb-1", edge_relations: { covers: "writing" } },
      });
    });

    it("sets trust on a repo whose settings column is null", async () => {
      const { port, seed } = make();
      const repo = newRepo();

      await seed(repo, null);
      await port.setSetting(repo, "trust", { level: "docs" });

      expect(await port.rawSettings(repo)).toEqual({
        trust: { level: "docs" },
      });
    });

    it("refuses a trust value that is undefined or a function, which JSON cannot hold, and keeps every setting as it was", async () => {
      const { port, seed } = make();
      const repo = newRepo();
      const held = { trust: { level: "docs" }, utopia: { kb_id: "kb-1" } };

      await seed(repo, held);
      const refusals = await Promise.all(
        [undefined, () => "docs"].map((value) =>
          port.setSetting(repo, "trust", value).then(
            () => "written",
            (error: Error) => error.message,
          ),
        ),
      );

      expect({ refusals, settings: await port.rawSettings(repo) }).toEqual({
        refusals: [
          `${repo}: the setting trust holds no JSON value; nothing was written`,
          `${repo}: the setting trust holds no JSON value; nothing was written`,
        ],
        settings: held,
      });
    });

    it("leaves no settings behind for a repo nobody onboarded", async () => {
      const { port } = make();
      const repo = newRepo();

      await port.setSetting(repo, "trust", { level: "docs" });

      expect(await port.rawSettings(repo)).toBeNull();
    });
  });
}

contract("in-memory", () => {
  const port = new InMemorySettings();

  return {
    port,
    seed: async (repo, settings) => {
      const row = port.repos.find((held) => held.full_name === repo);
      const stored = settings as Record<string, unknown> | null;

      if (row) {
        row.settings = stored;

        return;
      }
      port.repos.push({ full_name: repo, settings: stored });
    },
  };
});

if (pg.ok) {
  contract("postgres", () => {
    const pool = new Pool(PG_CONFIG);

    pools.push(pool);

    return {
      port: new PgSettings(pool),
      seed: async (repo, settings) => {
        const [owner, name] = repo.split("/");

        await pool.query(
          `INSERT INTO lore.repos (owner, name, full_name, settings) VALUES ($1, $2, $3, $4)
             ON CONFLICT (full_name) DO UPDATE SET settings = EXCLUDED.settings`,
          [owner, name, repo, JSON.stringify(settings)],
        );
      },
    };
  });
}

afterAll(async () => {
  if (!pg.ok) {
    return;
  }
  const pool = new Pool(PG_CONFIG);

  await pool.query("DELETE FROM lore.repos WHERE owner = 'test-one-key'");
  await pool.end();
});
