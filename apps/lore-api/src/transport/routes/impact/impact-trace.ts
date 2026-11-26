/** The trace port both impact routes read: the one `LORE_TRACE_BACKEND` selects, or none when the store that would answer it cannot be read, so the check says it is unavailable instead of reporting an empty store's silence. */

import { answeringTrace } from "@re-cinq/lore-shared/project/graphless-project.js";
import type { TracePort } from "@re-cinq/lore-shared/project/trace/trace-port.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { Pool } from "pg";

export type PoolGetter = () => Pool | null;

/** Throws when the backend is Utopia's and lore-api has no database for its records. */
export function impactTrace(getPool: PoolGetter): TracePort | null {
  return answeringTrace("lore-api", () => requiredPool(getPool));
}

function requiredPool(getPool: PoolGetter): Pool {
  const pool = getPool();

  enforceTrue(
    pool,
    Error,
    "lore-api has no database for the Utopia trace reads",
  );

  return pool;
}
