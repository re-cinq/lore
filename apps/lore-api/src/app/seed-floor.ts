// Before the server listens: the floor must hold the pipelines this release ships, so a prompt or setting changed here is what the next run uses. A floor out of reach must not stop the deploy — what it already holds is still what runs.
import type { Pool } from "pg";
import { packSyncResultLine } from "@re-cinq/lore-shared/pack-sync-result-line.js";
import type { PackSyncResult } from "../work/pack/sync-pack.js";
import { syncProductionPack } from "../work/pack/production-pack-deps.js";
import {
  floorConfigured,
  floorIfConfigured,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import {
  productionSeedDeps,
  seedFloorPipelines,
  type SeedDeps,
  type SeedFailure,
} from "../work/floor/seed-floor-pipelines.js";
import type {
  AgentPresence,
  FloorPresence,
} from "../transport/routes/agent-definitions/presence.js";
import {
  productionFloorMigrationDeps,
  runFloorMigrations,
  type FloorMigrationDeps,
} from "../work/floor/floor-migrations.js";

export interface FloorSeeding {
  configured(): boolean;
  deps(pool: Pool | null): SeedDeps;
  migrationDeps?(pool: Pool): FloorMigrationDeps;
  pack(pool: Pool): Promise<PackSyncResult>;
  presence(): Promise<Record<string, Pick<AgentPresence, "modelAvailable">>>;
  log(message: string, cause?: unknown): void;
  wait(ms: number): Promise<void>;
  /** Runs a task after the boot went on, so a floor that is still restarting holds up nothing. */
  later(task: () => Promise<void>): void;
}

const production: FloorSeeding = {
  configured: () => floorConfigured(),
  deps: (pool) => productionSeedDeps(process.env, pool),
  migrationDeps: (pool) => productionFloorMigrationDeps(pool),
  pack: (pool) => syncProductionPack(pool),
  presence: async () => {
    const definitions: FloorPresence | undefined =
      floorIfConfigured()?.agentDefinitions;

    return (await definitions?.presence()) ?? {};
  },
  log: (message, cause) => console.error(`[lore-api] ${message}`, cause ?? ""),
  wait: (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms).unref();
    }),
  later: (task) => {
    void task();
  },
};

/** The waits before each retry of a put the floor did not answer: eight minutes in all, longer than a floor takes to restart during an upgrade. */
export const RETRY_WAITS_MS = [5_000, 15_000, 45_000, 120_000, 300_000];

/** Seeds the floor, then runs each pending floor migration once when a database is connected, so an agent a migration names already exists on the floor. */
export async function seedAndMigrateFloor(
  pool: Pool | null,
  seeding: FloorSeeding = production,
): Promise<void> {
  await seedFloor(pool, seeding);

  if (pool) {
    await migrateFloor(pool, seeding);
  }
}

export async function seedFloor(
  pool: Pool | null,
  seeding: FloorSeeding = production,
): Promise<void> {
  if (!seeding.configured()) {
    return;
  }

  try {
    const { changed, failed } = await seedFloorPipelines(seeding.deps(pool));

    seeding.log(`floor pipelines put: ${changed.join(", ") || "none changed"}`);
    reportRefusals(seeding, failed.filter(refused));
    retryLater(seeding, pool, failed.filter(unreached));
    await reportUnrunnableModels(seeding);
  } catch (err) {
    seeding.log(
      "floor pipeline put FAILED — the floor keeps what it holds:",
      err,
    );
  }
}

function unreached(failure: SeedFailure): boolean {
  return failure.unreached === true;
}

function refused(failure: SeedFailure): boolean {
  return !unreached(failure);
}

/** A put the floor did not answer is tried again after the boot: on 2026-12-01 an upgrade restarted the floor beside lore-api, one put failed with "fetch failed", and the floor kept the old line until lore-api next started. */
function retryLater(
  seeding: FloorSeeding,
  pool: Pool | null,
  failed: SeedFailure[],
): void {
  if (failed.length === 0) {
    return;
  }

  seeding.log(
    `floor did not answer for: ${failed.map(described).join(", ")}. Trying again in the background`,
  );
  seeding.later(() => retryUnreached(seeding, pool, namesOf(failed)));
}

async function retryUnreached(
  seeding: FloorSeeding,
  pool: Pool | null,
  names: string[],
): Promise<void> {
  let left = names;

  for (const [index, wait] of RETRY_WAITS_MS.entries()) {
    await seeding.wait(wait);
    left = await retryOnce(seeding, pool, left, index + 1);

    if (left.length === 0) {
      return;
    }
  }

  seeding.log(
    `floor still out of reach after ${RETRY_WAITS_MS.length} retries for: ${left.join(", ")}. The next start puts ${left.length === 1 ? "it" : "them"}`,
  );
}

/** Puts the named files again and answers the ones the floor still did not answer. A read that throws (the floor's own list of agents is asked first) leaves all of them. */
async function retryOnce(
  seeding: FloorSeeding,
  pool: Pool | null,
  names: string[],
  attempt: number,
): Promise<string[]> {
  try {
    return await putAgain(
      seeding,
      onlyFiles(seeding.deps(pool), names),
      attempt,
    );
  } catch (err) {
    seeding.log(
      `floor pipeline put FAILED on retry ${attempt}, trying again:`,
      err,
    );

    return names;
  }
}

async function putAgain(
  seeding: FloorSeeding,
  deps: SeedDeps,
  attempt: number,
): Promise<string[]> {
  const { changed, failed } = await seedFloorPipelines(deps);

  seeding.log(
    `floor pipelines put on retry ${attempt}: ${changed.join(", ") || "none changed"}`,
  );
  reportRefusals(seeding, failed.filter(refused));

  return namesOf(failed.filter(unreached));
}

function onlyFiles(deps: SeedDeps, names: string[]): SeedDeps {
  return {
    ...deps,
    files: async () =>
      (await deps.files()).filter((file) => names.includes(file.name)),
  };
}

function namesOf(failed: SeedFailure[]): string[] {
  return failed.map((failure) => failure.name);
}

/** After seeding, so an agent a migration names already exists on the floor. A failed migration and the ones after it run again on the next boot. */
export async function migrateFloor(
  pool: Pool,
  seeding: FloorSeeding = production,
): Promise<void> {
  if (!seeding.configured()) {
    return;
  }

  try {
    const { applied, failed } = await runFloorMigrations(
      migrationDepsOf(pool, seeding),
    );

    seeding.log(`floor migrations applied: ${applied.join(", ") || "none"}`);
    reportRefusals(seeding, failed ? [failed] : []);
  } catch (err) {
    seeding.log("floor migrations FAILED — they run again next boot:", err);
  }
}

function migrationDepsOf(
  pool: Pool,
  seeding: FloorSeeding,
): FloorMigrationDeps {
  return (seeding.migrationDeps ?? productionFloorMigrationDeps)(pool);
}

/** After the migrations, so a pack's extension is appended to the prompt this release ships. A pack that cannot be applied leaves the floor as it is; the push and the tick try again. */
export async function syncPackAtBoot(
  pool: Pool,
  seeding: FloorSeeding = production,
): Promise<void> {
  if (!seeding.configured()) {
    return;
  }

  try {
    const result = await seeding.pack(pool);

    if ("skipped" in result || result.status !== "unconfigured") {
      seeding.log(packSyncResultLine(result));
    }
  } catch (err) {
    seeding.log("pack sync crashed — the floor keeps what it holds:", err);
  }
}

async function reportUnrunnableModels(seeding: FloorSeeding): Promise<void> {
  try {
    const unrunnable = Object.entries(await seeding.presence())
      .filter(([, agent]) => agent.modelAvailable === false)
      .map(([id]) => id)
      .sort();

    if (unrunnable.length > 0) {
      seeding.log(
        `agents whose model no cluster can run: ${unrunnable.join(", ")}`,
      );
    }
  } catch (err) {
    seeding.log("agent model check skipped:", err);
  }
}

function reportRefusals(seeding: FloorSeeding, failed: SeedFailure[]): void {
  if (failed.length === 0) {
    return;
  }

  seeding.log(
    `floor REFUSED, and keeps what it holds for: ${failed.map(described).join(", ")}`,
  );
}

function described(failure: SeedFailure): string {
  return `${failure.name} (${failure.reason})`;
}
