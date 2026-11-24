import { readFileSync } from "node:fs";
import { dbConfigFromEnv } from "@re-cinq/lore-shared/db/pg-pool.js";
import pg from "pg";
import { runUpgradeCleanup } from "./upgrade-cleanup.js";

const serviceAccountDir = "/var/run/secrets/kubernetes.io/serviceaccount";
const pool = new pg.Pool(dbConfigFromEnv());

try {
  await runUpgradeCleanup({
    pool,
    kubernetesApiUrl: `https://${process.env.KUBERNETES_SERVICE_HOST}:${process.env.KUBERNETES_SERVICE_PORT}`,
    kubernetesToken: readFileSync(`${serviceAccountDir}/token`, "utf8").trim(),
    namespace: process.env.LORE_NAMESPACE ?? "lore-api",
    deploymentName: process.env.LORE_DEPLOYMENT_NAME ?? "lore-api-helm",
    waitTimeoutMs: 300_000,
    pollIntervalMs: 5_000,
  });
} catch (err) {
  console.error(`[lore] ${err instanceof Error ? err.message : String(err)}`);
  await pool.end();
  process.exit(1);
}

await pool.end();
