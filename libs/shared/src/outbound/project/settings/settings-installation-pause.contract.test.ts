import { randomInt, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { PgSettings } from "./settings-pg.js";
import { probeTestDatabase, testDatabase } from "../../../lib/test-database.js";

const TEST_DB = testDatabase();
const PG_CONFIG = TEST_DB.config;
const OWNER_PREFIX = "test-inst-pause";

async function pgAvailable(): Promise<{ ok: boolean; why: string }> {
  const probe = new Pool({ ...PG_CONFIG, connectionTimeoutMillis: 1000 });

  try {
    const { rows } = await probe.query<{ present: boolean }>(
      `SELECT to_regclass('lore.repos') IS NOT NULL
          AND to_regclass('lore.github_installations') IS NOT NULL AS present`,
    );

    return rows[0]?.present
      ? { ok: true, why: "" }
      : {
          ok: false,
          why: "lore.repos or lore.github_installations is absent, schema not applied",
        };
  } catch (err) {
    return { ok: false, why: `unreachable: ${(err as Error).message}` };
  } finally {
    await probe.end();
  }
}

const pgProbe = await probeTestDatabase(TEST_DB, pgAvailable);
const pg = pgProbe.ok;
const pools: Pool[] = [];

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));

  if (!pg) {
    return;
  }
  const cleanup = new Pool(PG_CONFIG);

  await cleanup.query(`DELETE FROM lore.repos WHERE owner LIKE $1`, [
    `${OWNER_PREFIX}-%`,
  ]);
  await cleanup.query(
    `DELETE FROM lore.github_installations WHERE account_login LIKE $1`,
    [`${OWNER_PREFIX}-%`],
  );
  await cleanup.end();
});

describe("the installation-pause Postgres filter is actually exercised", () => {
  it(
    pg
      ? "runs against a migrated Postgres"
      : `SKIPPED, ${pgProbe.why} (a stubbed pool proves nothing about the SQL)`,
    () => {
      expect(pg || process.env.LORE_REQUIRE_PG_CONTRACT !== "1").toBe(true);
    },
  );
});

describe.skipIf(!pg)(
  "PgSettings background-sweep repos under a paused installation (FR-584, real Postgres)",
  () => {
    function connect() {
      const pool = new Pool(PG_CONFIG);

      pools.push(pool);

      return pool;
    }

    async function seedRepo(pool: Pool, owner: string) {
      await pool.query(
        "INSERT INTO lore.repos (owner, name, full_name, settings, onboarding_pr_merged) VALUES ($1, 'app', $2, '{}'::jsonb, true)",
        [owner, `${owner}/app`],
      );
    }

    async function seedInstallation(
      pool: Pool,
      owner: string,
      suspendedAt: Date | null,
    ) {
      await pool.query(
        "INSERT INTO lore.github_installations (installation_id, account_login, account_type, repository_selection, suspended_at) VALUES ($1, $2, 'Organization', 'all', $3)",
        [randomInt(1, 2 ** 47), owner, suspendedAt],
      );
    }

    it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-584" })(
      "drops the repos of an organization whose installation was uninstalled (its row removed) while another organization's installation is stored, as the onboarding gate does",
      async () => {
        const pool = connect();
        const id = randomUUID().slice(0, 8);
        const active = `${OWNER_PREFIX}-active-${id}`;
        const suspended = `${OWNER_PREFIX}-suspended-${id}`;
        const uninstalled = `${OWNER_PREFIX}-uninstalled-${id}`;

        await seedInstallation(pool, active, null);
        await seedInstallation(
          pool,
          suspended,
          new Date("2026-08-01T00:00:00Z"),
        );
        await seedRepo(pool, active);
        await seedRepo(pool, suspended);
        await seedRepo(pool, uninstalled);

        const store = new PgSettings(pool);
        const ours = (names: string[]) =>
          names.filter((n) => n.endsWith(`-${id}/app`)).sort();

        expect({
          activeRepos: ours(await store.activeRepos()),
          onboardedRepos: ours(
            (await store.onboardedRepos()).map((r) => r.full_name),
          ),
          onboardedRepoSettings: ours(
            (await store.onboardedRepoSettings()).map((r) => r.full_name),
          ),
          allRepos: ours(await store.allRepos()),
        }).toEqual({
          activeRepos: [`${active}/app`],
          onboardedRepos: [`${active}/app`],
          onboardedRepoSettings: [`${active}/app`],
          allRepos: [`${active}/app`, `${suspended}/app`, `${uninstalled}/app`],
        });
      },
    );
  },
);
