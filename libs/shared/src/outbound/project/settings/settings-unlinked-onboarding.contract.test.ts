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

describe("the Postgres unlinked onboarding contract is actually exercised", () => {
  it("runs the Postgres contract, or explains why it is skipped", () => {
    enforceTrue(
      !(!pg.ok && process.env.LORE_REQUIRE_PG_CONTRACT === "1"),
      Error,
      `Postgres contract required but ${pg.why}`,
    );

    expect(pg.ok || pg.why.length > 0).toBe(true);
  });
});

type Seed = (repo: string) => Promise<void>;

function contract(
  name: string,
  make: () => { port: SettingsPort; seed: Seed },
) {
  describe(`SettingsPort unlinked onboarding (${name})`, () => {
    it("lists a repo with no onboarding URL until its onboarding pull request is recorded merged", async () => {
      const { port, seed } = make();
      const repo = `test-unlinked/${randomUUID().slice(0, 8)}`;

      await seed(repo);

      const listed = await port.unlinkedOnboardingRepos();
      const row = listed.find((r) => r.full_name === repo);

      await port.recordOnboardingMerged(
        row?.id ?? "",
        "https://github.com/acme/app/pull/9",
      );

      expect({
        listedBefore: listed.some((r) => r.full_name === repo),
        listedAfter: (await port.unlinkedOnboardingRepos()).some(
          (r) => r.full_name === repo,
        ),
        isOnboarded: await port.isOnboarded(repo),
      }).toEqual({ listedBefore: true, listedAfter: false, isOnboarded: true });
    });
  });
}

contract("in-memory", () => {
  const port = new InMemorySettings();

  return {
    port,
    seed: async (repo) => {
      port.repos.push({ id: randomUUID(), full_name: repo });
    },
  };
});

if (pg.ok) {
  contract("postgres", () => {
    const pool = new Pool(PG_CONFIG);

    pools.push(pool);

    return {
      port: new PgSettings(pool),
      seed: async (repo) => {
        const [owner, name] = repo.split("/");

        await pool.query(
          "INSERT INTO lore.repos (owner, name, full_name) VALUES ($1, $2, $3)",
          [owner, name, repo],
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

  await pool.query("DELETE FROM lore.repos WHERE owner = 'test-unlinked'");
  await pool.end();
});
