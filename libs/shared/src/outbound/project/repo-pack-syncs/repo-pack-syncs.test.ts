import { describe, it, expect, afterAll } from "vitest";
import { Pool } from "pg";
import { probeTestDatabase, testDatabase } from "../../../lib/test-database.js";
import type { RepoPackSync } from "../../../domain/models/repo-pack-sync.js";
import { InMemoryRepoPackSyncs } from "./repo-pack-syncs-memory.js";
import { PgRepoPackSyncs } from "./repo-pack-syncs-pg.js";
import type { RepoPackSyncsPort } from "./repo-pack-syncs-port.js";

const TEST_DB = testDatabase();

async function pgAvailable(): Promise<{ ok: boolean; why: string }> {
  const probe = new Pool({ ...TEST_DB.config, connectionTimeoutMillis: 1000 });

  try {
    const { rows } = await probe.query<{ present: boolean }>(
      `SELECT to_regclass('lore.repo_pack_syncs') IS NOT NULL AS present`,
    );

    return rows[0]?.present
      ? { ok: true, why: "" }
      : {
          ok: false,
          why: "lore.repo_pack_syncs is absent: migrations not applied",
        };
  } catch (err) {
    return { ok: false, why: `unreachable: ${(err as Error).message}` };
  } finally {
    await probe.end();
  }
}

const pools: Pool[] = [];

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
});

const goodSync: RepoPackSync = {
  repo: "re-cinq/lore",
  commit: "9a7b72d",
  belowVersion: "35c9e97:4f1c2aa",
  appliedAt: new Date("2026-12-09T10:00:00Z"),
  agents: [
    {
      name: "code-review",
      source: "override",
      path: ".lore/agents/code-review.md",
    },
  ],
  skills: ["acme-review"],
  lines: [],
  refusedFiles: [
    { path: ".lore/agents/reviewer.md", reason: "unknown key modle" },
  ],
  error: null,
  errorAt: null,
};

const otherSync: RepoPackSync = {
  ...goodSync,
  repo: "re-cinq/other",
  commit: "c0ffee1",
};

function contract(
  name: string,
  create: () => Promise<RepoPackSyncsPort>,
): void {
  describe(`RepoPackSyncsPort contract (${name})`, () => {
    it("reads the sync written for re-cinq/lore exactly as written", async () => {
      const syncs = await create();

      await syncs.write(goodSync);

      expect(await syncs.read("re-cinq/lore")).toEqual(goodSync);
    });

    it("reads null for re-cinq/other, which never synced, while re-cinq/lore has a row", async () => {
      const syncs = await create();

      await syncs.write(goodSync);

      expect(await syncs.read("re-cinq/other")).toBeNull();
    });

    it("replaces re-cinq/lore's first sync with its second and leaves re-cinq/other's row untouched", async () => {
      const syncs = await create();
      const failedSync: RepoPackSync = {
        ...goodSync,
        commit: "beef123",
        agents: [],
        error: "HTTP 502",
        errorAt: new Date("2026-12-09T11:00:00Z"),
      };

      await syncs.write(goodSync);
      await syncs.write(otherSync);
      await syncs.write(failedSync);

      expect({
        lore: await syncs.read("re-cinq/lore"),
        other: await syncs.read("re-cinq/other"),
      }).toEqual({ lore: failedSync, other: otherSync });
    });
  });
}

contract("memory", async () => new InMemoryRepoPackSyncs());

const pg = await probeTestDatabase(TEST_DB, pgAvailable);

if (pg.ok) {
  const pool = new Pool(TEST_DB.config);

  pools.push(pool);
  contract("postgres", async () => {
    await pool.query(
      `DELETE FROM lore.repo_pack_syncs WHERE repo IN ('re-cinq/lore', 're-cinq/other')`,
    );

    return new PgRepoPackSyncs(pool);
  });
}
