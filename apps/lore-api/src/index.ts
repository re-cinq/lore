import type { Pool } from "pg";
import { initOtel } from "./outbound/otel-init.js";
import { watchLlmHealth } from "@re-cinq/lore-shared/llm/llm-health.js";
import pg from "pg";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { setMemoryPool } from "@re-cinq/lore-server-core/features/memory/memory.js";
import { setPipelinePool } from "@re-cinq/lore-server-core/features/pipeline/pipeline.js";
import { embeddingsStartLine, Llm } from "@re-cinq/lore-shared";
import { PgUsage } from "@re-cinq/lore-shared/project/usage/usage-pg.js";
import { PgWebhookActivity } from "@re-cinq/lore-shared/project/events/webhook-activity-pg.js";
import { watchWebhookHealth } from "@re-cinq/lore-shared/webhook-health/webhook-health-check.js";
import { PgSettings } from "@re-cinq/lore-shared/project/settings/settings-pg.js";
import {
  useMirrorOwner,
  useRunStarts,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { PgRunStartStore } from "@re-cinq/lore-shared/floor/run-starts-pg.js";
import { loadDefaultTemplates } from "@re-cinq/lore-server-core/features/context/context-assembly.js";
import { enforceBootEnv } from "./app/boot-env.js";
import { enforceCiAuthModeRowsFromEnv } from "./app/ci-auth-mode-at-boot.js";
import { startHttpServer } from "./app/http-server.js";
import { listenThenRefresh } from "./app/listen-then-refresh.js";
import { dbConfigFromEnv } from "@re-cinq/lore-shared/db/pg-pool.js";
import { seedFloor, migrateFloor, syncPackAtBoot } from "./app/seed-floor.js";
import { packManagedNames } from "@re-cinq/lore-shared/project/settings/pack-sync-store.js";
import type { SkillFile } from "@re-cinq/lore-shared/agent-defaults/skill-file.js";
import { loadSkillDefaults } from "@re-cinq/lore-shared/agent-defaults/skill-defaults-files.js";
import { applySkillRevisions } from "@re-cinq/lore-shared/agent-defaults/skill-revisions.js";
import { seedSkillDefaults } from "@re-cinq/lore-shared/agent-defaults/skill-defaults-seed.js";
import { registerBilledCostGauge } from "./outbound/billed-cost-gauge.js";
import { setGitHubInstallationsPool } from "./outbound/github-client.js";
import { createRequire } from "node:module";
import { reportServiceStart } from "@re-cinq/lore-shared/project/service-versions/package-versions.js";
import { PgServiceVersions } from "@re-cinq/lore-shared/project/service-versions/service-versions-pg.js";
import {
  checkUtopiaBasesAtBoot,
  settleUtopiaPushKeysAtBoot,
} from "./app/utopia-at-boot.js";
import {
  backfillRepoIdentitiesAtBoot,
  refreshDefaultBranchesAtBoot,
} from "./app/repo-identity-at-boot.js";

// The bundled packages GET /api/versions lists for lore-api, as this module resolves them.
const LORE_API_REPORT = {
  service: "lore-api",
  required: createRequire(import.meta.url),
  bundled: [
    "@re-cinq/floor-client",
    "@re-cinq/floor-pipeline",
    "@re-cinq/planning-document",
    "@re-cinq/planning-sync",
    "@re-cinq/planning-yjs",
  ],
};

// Shared mutable state: the DB pool is created in main() and read lazily by route handlers via getPool().
const state: { pool: Pool | null } = { pool: null };
const getPool = () => state.pool;

async function main() {
  enforceBootEnv(process.env);
  await initOtel();

  const dbHost = process.env.LORE_DB_HOST;

  logStartModes(dbHost);
  state.pool = dbHost ? connectDatabase(dbHost) : null;

  loadDefaultTemplates();

  if (state.pool) {
    await seedShippedSkills(state.pool);
  }
  await seedFloor(state.pool);

  if (state.pool) {
    await migrateAndReport(state.pool);
  }

  await listenThenRefreshBranches();
}

/** The modes an operator chose, said once at start: an install with no embeddings key searches by keywords on purpose, and one with no database serves 503s. */
function logStartModes(dbHost: string | undefined): void {
  console.error(`[lore-api] ${embeddingsStartLine()}`);

  if (!dbHost) {
    console.error(
      "[lore-api] Database mode: none (LORE_DB_HOST not set) — routes fail soft with 503",
    );
  }
}

/** Once the port is open, the repository rows' default branches are brought up to GitHub's in the background: GitHub never holds the start. The stored Utopia push keys are settled in the background too, after a delay that lets the pod this one replaces stop first. */
function listenThenRefreshBranches(): Promise<void> {
  const pool = state.pool;

  return listenThenRefresh(
    () => startHttpServer(getPool),
    async () => {
      void watchLlmHealth({
        env: process.env,
        service: "lore-api",
        log: console.error,
      });

      if (pool) {
        void settleUtopiaPushKeysAtBoot(pool);
        void watchWebhooksAtBoot(pool);
        await refreshDefaultBranchesAtBoot(pool);
      }
    },
  );
}

function watchWebhooksAtBoot(pool: Pool): Promise<() => void> {
  const settings = new PgSettings(pool);

  return watchWebhookHealth({
    activity: new PgWebhookActivity(pool),
    onboardedRepos: async () => (await settings.onboardedRepos()).length,
    now: () => new Date(),
    log: console.error,
  });
}

/** The floor's migrations and the repository rows' GitHub ids, then lore-api's row in lore.service_versions: the build it runs. Who can read Lore's Utopia bases is checked in the background. */
async function migrateAndReport(pool: Pool): Promise<void> {
  await migrateFloor(pool);
  await enforceCiAuthModeRowsFromEnv(pool, process.env);
  await backfillRepoIdentitiesAtBoot(pool);
  await syncPackAtBoot(pool);
  await reportServiceStart(new PgServiceVersions(pool), LORE_API_REPORT);
  void checkUtopiaBasesAtBoot(pool);
}

/** One pool reaches five consumers: the three server-core module singletons, the LLM usage sink and the floor client's mirror lookup. */
function connectDatabase(dbHost: string): Pool {
  const dbPool = createPool();

  setPool(dbPool);
  setMemoryPool(dbPool);
  setPipelinePool(dbPool);
  setGitHubInstallationsPool(() => dbPool);
  Llm.configure({ usage: new PgUsage(dbPool) });
  const settings = new PgSettings(dbPool);

  useMirrorOwner((repo) => settings.mirrorOwner(repo));
  useRunStarts(new PgRunStartStore(dbPool));
  registerBilledCostGauge(dbPool);
  console.error(`[lore-api] Database mode: PostgreSQL at ${dbHost}`);

  return dbPool;
}

async function seedShippedSkills(pool: Pool): Promise<void> {
  const skills = loadSkillDefaults();

  try {
    await seedSkillDefaults(pool, skills);
    console.error(`[lore-api] skill defaults seeded`);
  } catch (err) {
    console.error(`[lore-api] failed to seed skill defaults:`, err);
  }

  await reviseShippedSkills(pool, skills);
}

const REVISIONS_FAILED =
  "[lore-api] failed to apply skill revisions, they run again next boot:";

async function reviseShippedSkills(
  pool: Pool,
  skills: SkillFile[],
): Promise<void> {
  try {
    const packSkills = await packManagedNames(pool, "skills");
    const revised = await applySkillRevisions(
      pool,
      skills,
      undefined,
      packSkills,
    );

    console.error(
      `[lore-api] skill revisions applied: ${revised.join(", ") || "none"}`,
    );
  } catch (err) {
    console.error(REVISIONS_FAILED, err);
  }
}

function createPool(): Pool {
  const dbPool = new pg.Pool(dbConfigFromEnv());

  // An idle client's error surfaces on the pool rather than a query, and unhandled it takes the process down.
  dbPool.on("error", (err) => {
    console.error("[lore-api] pg pool error (idle client):", err);
  });

  return dbPool;
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
