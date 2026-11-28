import { z } from "zod";
import type { Pool } from "pg";
import type { ServerRoute } from "@hapi/hapi";
import { bearerScope } from "../../http/bearer-scope.js";
import { zodResponse } from "../../http/zod-response.js";
import {
  sharedTokenReadiness,
  sharedTokenWithdrawn,
} from "../../http/shared-token-use.js";
import { withPool } from "../with-pool.js";

const ReadinessSchema = z.object({
  ready: z.boolean(),
  ready_at: z.string(),
  window_started_at: z.string(),
  last_use_at: z.string().nullable(),
  withdrawn: z.boolean(),
});

interface ReadinessRow {
  started_at: Date;
  last_use_at: Date | null;
}

const READINESS_SQL = `SELECT w.started_at, (SELECT max(used_at) FROM lore.shared_token_uses) AS last_use_at
           FROM lore.shared_token_window w LIMIT 1`;

/** FR-124, FR-125, FR-530: whether the shared admin token may be withdrawn, and whether it is. A request made with the token is recorded before this runs, so asking with it moves `ready_at`. */
export function sharedTokenReadinessRoute(
  getPool: () => Pool | null,
): ServerRoute {
  return {
    method: "GET",
    path: "/api/shared-token/readiness",
    options: zodResponse(bearerScope("admin"), ReadinessSchema, {
      name: "SharedTokenReadiness",
      description:
        "Whether the shared admin token has gone 30 days without a use since the later of the window start and the last use, and whether it is withdrawn already (lore-api's environment holds none)",
    }),
    handler: withPool(getPool, async (pool, _request, h) =>
      h.response(await readinessOf(pool)),
    ),
  };
}

async function readinessOf(
  pool: Pool,
): Promise<z.infer<typeof ReadinessSchema>> {
  const { rows } = await pool.query<ReadinessRow>(READINESS_SQL);
  const { started_at: startedAt, last_use_at: lastUseAt } = rows[0];
  const { ready, readyAt } = sharedTokenReadiness({
    startedAt,
    lastUseAt,
    now: new Date(),
  });

  return {
    ready,
    ready_at: readyAt.toISOString(),
    window_started_at: startedAt.toISOString(),
    last_use_at: lastUseAt ? lastUseAt.toISOString() : null,
    withdrawn: sharedTokenWithdrawn(),
  };
}
