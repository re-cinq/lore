import { readFileSync } from "node:fs";
import { dbConfigFromEnv } from "@re-cinq/lore-shared/db/pg-pool.js";
import pg from "pg";
import type { UpgradeCleanupInput } from "./upgrade-cleanup.js";

const serviceAccountDir = "/var/run/secrets/kubernetes.io/serviceaccount";

export async function runCleanupCli(
  run: (input: UpgradeCleanupInput) => Promise<void>,
): Promise<void> {
  const pool = new pg.Pool(dbConfigFromEnv());

  try {
    await run(cleanupInput(pool));
  } catch (err) {
    console.error(`[lore] ${err instanceof Error ? err.message : String(err)}`);
    await pool.end();
    process.exit(1);
  }

  await pool.end();
}

function cleanupInput(pool: pg.Pool): UpgradeCleanupInput {
  return {
    pool,
    kubernetesApiUrl: `https://${process.env.KUBERNETES_SERVICE_HOST}:${process.env.KUBERNETES_SERVICE_PORT}`,
    kubernetesToken: readFileSync(`${serviceAccountDir}/token`, "utf8").trim(),
    namespace: process.env.LORE_NAMESPACE ?? "lore-api",
    deploymentName: process.env.LORE_DEPLOYMENT_NAME ?? "lore-api",
    waitTimeoutMs: 300_000,
    // Under the Job's deadline of 270 s, so a first install whose migrations are late still ends well.
    schemaWaitMs: 150_000,
    pollIntervalMs: 5_000,
    log: (line) => console.error(`[lore] ${line}`),
  };
}
