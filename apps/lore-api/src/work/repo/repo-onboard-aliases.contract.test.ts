import { randomInt } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { Pool } from "pg";
import {
  probeTestDatabase,
  testDatabase,
} from "@re-cinq/lore-shared/lib/test-database.js";
import { onboardRepo } from "./repo-onboard.js";

const TEST_DB = testDatabase();

async function schemaPresent(): Promise<{ ok: boolean; why: string }> {
  const probe = new Pool({ ...TEST_DB.config, connectionTimeoutMillis: 1000 });

  try {
    const { rows } = await probe.query<{ present: boolean }>(
      `SELECT to_regclass('lore.repos') IS NOT NULL AND to_regclass('pipeline.tasks') IS NOT NULL AS present`,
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

const pgProbe = await probeTestDatabase(TEST_DB, schemaPresent);
const pool = new Pool({ ...TEST_DB.config, max: 8 });
const scenes: Scene[] = [];

interface Scene {
  githubId: string;
  names: string[];
}

function scene(names: (owner: string) => string[]): Scene {
  const owner = `aliases-${randomInt(1_000_000_000)}`;
  const made = {
    githubId: String(randomInt(1_000_000_000, 2_000_000_000)),
    names: names(owner),
  };

  scenes.push(made);

  return made;
}

async function deleteScene({ githubId, names }: Scene): Promise<void> {
  await pool.query(
    "DELETE FROM pipeline.task_events WHERE task_id IN (SELECT id FROM pipeline.tasks WHERE target_repo = ANY($1::text[]))",
    [names],
  );
  await pool.query(
    "DELETE FROM pipeline.tasks WHERE target_repo = ANY($1::text[])",
    [names],
  );
  await pool.query(
    "DELETE FROM lore.repos WHERE github_id = $1 OR full_name = ANY($2::text[])",
    [githubId, names],
  );
}

afterEach(async () => {
  if (pgProbe.ok) {
    await Promise.all(scenes.splice(0).map(deleteScene));
  }
});

afterAll(async () => {
  await pool.end();
});

async function onboardedTogether({ githubId, names }: Scene) {
  const starts: string[] = [];
  const answers = await Promise.all(
    names.map((name) =>
      onboardRepo(pool, name, {
        identityOf: () =>
          Promise.resolve({
            id: githubId,
            ownerId: "42",
            defaultBranch: "main",
          }),
        floorStart: (onboarding) => {
          starts.push(onboarding.repo);

          return Promise.resolve();
        },
      }),
    ),
  );
  const rows = await pool.query(
    "SELECT full_name FROM lore.repos WHERE github_id = $1 OR full_name = ANY($2::text[])",
    [githubId, names],
  );
  const tasks = await pool.query(
    "SELECT target_repo FROM pipeline.tasks WHERE target_repo = ANY($1::text[]) AND task_type = 'onboard'",
    [names],
  );

  return {
    queued: answers.filter(
      (answer) => "task_id" in answer && !("blocked" in answer),
    ).length,
    blocked: answers.flatMap((answer) =>
      "blocked" in answer ? [answer.blocked] : [],
    ),
    rows: rows.rowCount,
    tasks: tasks.rowCount,
    runs: starts.length,
  };
}

describe.skipIf(!pgProbe.ok)(
  `two requests at once for one GitHub repository${pgProbe.ok ? "" : ` (skipped: ${pgProbe.why})`}`,
  () => {
    it("leave one row, one task and one run when two names that resolve to one GitHub id nobody has onboarded are onboarded at the same moment", async () => {
      const outcome = await onboardedTogether(
        scene((owner) => [`${owner}/first-name`, `${owner}/second-name`]),
      );

      expect(outcome).toEqual({
        queued: 1,
        blocked: ["in-flight"],
        rows: 1,
        tasks: 1,
        runs: 1,
      });
    });

    it("leave one row, one task and one run when two letter cases of one name are onboarded at the same moment", async () => {
      const outcome = await onboardedTogether(
        scene((owner) => [`${owner}/app`, `${owner}/App`]),
      );

      expect(outcome).toEqual({
        queued: 1,
        blocked: ["in-flight"],
        rows: 1,
        tasks: 1,
        runs: 1,
      });
    });
  },
);
