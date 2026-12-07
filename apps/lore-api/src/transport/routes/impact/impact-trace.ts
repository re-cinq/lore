/** The trace port both impact routes read: the one the repository's knowledge layer selects (else `LORE_TRACE_BACKEND`), or none when the store that would answer it cannot be read, so the check says it is unavailable instead of reporting an empty store's silence. */

import { answeringTrace } from "@re-cinq/lore-shared/project/graphless-project.js";
import { readProjectLayer } from "@re-cinq/lore-shared/project/knowledge/project-layer.js";
import { traceBackendFor } from "@re-cinq/lore-shared/project/trace/trace-select.js";
import type { TracePort } from "@re-cinq/lore-shared/project/trace/trace-port.js";
import type { KnowledgeBackend } from "@re-cinq/lore-shared/knowledge-backend.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { Pool } from "pg";

export type PoolGetter = () => Pool | null;

export interface ImpactTrace {
  trace: TracePort | null;
  /** The backend that answers, for the timing line the comparison day reads. */
  backend: KnowledgeBackend;
}

/** Throws when the repository's settings cannot be read, so the check says it is unavailable instead of answering from a store the project moved away from. Its trace port throws when the backend is Utopia's and lore-api has no database for its records. Without a database the repository names no layer, and the install's choice stands. */
export async function impactTrace(
  getPool: PoolGetter,
  repo: string,
): Promise<ImpactTrace> {
  const pool = getPool();
  const layer = pool ? await readProjectLayer(pool, repo) : undefined;

  return {
    trace: answeringTrace("lore-api", () => requiredPool(getPool), layer),
    backend: traceBackendFor(process.env, layer),
  };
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
