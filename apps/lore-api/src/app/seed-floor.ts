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
} from "../work/floor/floor-migrations.js";

export interface FloorSeeding {
  configured(): boolean;
  deps(pool: Pool | null): SeedDeps;
  pack(pool: Pool): Promise<PackSyncResult>;
  presence(): Promise<Record<string, Pick<AgentPresence, "modelAvailable">>>;
  log(message: string, cause?: unknown): void;
}

const production: FloorSeeding = {
  configured: () => floorConfigured(),
  deps: (pool) => productionSeedDeps(process.env, pool),
  pack: (pool) => syncProductionPack(pool),
  presence: async () => {
    const definitions: FloorPresence | undefined =
      floorIfConfigured()?.agentDefinitions;

    return (await definitions?.presence()) ?? {};
  },
  log: (message, cause) => console.error(`[lore-api] ${message}`, cause ?? ""),
};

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
    reportRefusals(seeding, failed);
    await reportUnrunnableModels(seeding);
  } catch (err) {
    seeding.log(
      "floor pipeline put FAILED — the floor keeps what it holds:",
      err,
    );
  }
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
      productionFloorMigrationDeps(pool),
    );

    seeding.log(`floor migrations applied: ${applied.join(", ") || "none"}`);
    reportRefusals(seeding, failed ? [failed] : []);
  } catch (err) {
    seeding.log("floor migrations FAILED — they run again next boot:", err);
  }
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
