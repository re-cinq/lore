/** Shared Postgres pool builder (dedupes 3 byte-identical copies across floor/stations); `getPool` throws until `initPool` has run, so repository singletons can stay lazy and still fail loudly. */

import pg from "pg";
import { enforceTrue } from "../../lib/enforce.js";
import { requiredEnv, requiredPort } from "../../lib/required-env.js";

let pool: pg.Pool | null = null;
/** One connection of its own for `isDbAvailable`, so a health probe never queues behind handlers holding every connection of `pool` (#4668: the stations' liveness probe missed its 1 s timeout that way and the pod was killed every ~90 s). */
let probePool: pg.Pool | null = null;

export interface DbConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string | undefined;
}

/** Connection settings are deployment facts, never code defaults: every chart and `scripts/dev/start.tsx` set all four, so a missing one is a broken deployment that must fail at boot instead of silently dialing localhost. */
export function dbConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): DbConfig {
  return {
    host: requiredEnv(env, "LORE_DB_HOST"),
    port: requiredPort(env, "LORE_DB_PORT"),
    database: requiredEnv(env, "LORE_DB_NAME"),
    user: requiredEnv(env, "LORE_DB_USER"),
    password: env.LORE_DB_PASSWORD,
  };
}

export function initPool(env: NodeJS.ProcessEnv = process.env): pg.Pool {
  const config = dbConfigFromEnv(env);

  pool = withIdleErrorLogged(new pg.Pool({ ...config, max: 5 }));
  probePool = withIdleErrorLogged(new pg.Pool({ ...config, max: 1 }));

  return pool;
}

// Without this handler an idle client error takes the process down (unhandled 'error' event).
function withIdleErrorLogged(created: pg.Pool): pg.Pool {
  created.on("error", (err) => {
    console.error("[db] pg pool error (idle client):", err);
  });

  return created;
}

export function getPool(): pg.Pool {
  enforceTrue(pool, Error, "DB pool not initialized — call initPool() first");

  return pool;
}

/** Whether Postgres answers — what a readiness probe actually asks. */
export async function isDbAvailable(): Promise<boolean> {
  try {
    enforceTrue(
      probePool,
      Error,
      "DB pool not initialized — call initPool() first",
    );
    await probePool.query("SELECT 1");

    return true;
  } catch {
    return false;
  }
}

/** Closes both pools, at shutdown. */
export async function endPools(): Promise<void> {
  await Promise.all([pool?.end(), probePool?.end()]);
  resetPool();
}

/** Test seam: drop the pools so a fresh `initPool` can run. */
export function resetPool(): void {
  pool = null;
  probePool = null;
}
