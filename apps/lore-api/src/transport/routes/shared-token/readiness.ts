import { z } from "zod";
import type { Pool } from "pg";
import type { ServerRoute } from "@hapi/hapi";
import { bearerScope } from "../../http/bearer-scope.js";
import { zodResponse } from "../../http/zod-response.js";
import {
  READINESS_PATH,
  sharedTokenQuietDays,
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
  quiet_days: z.number().int(),
});

interface ReadinessRow {
  started_at: Date;
  last_use_at: Date | null;
}

const READINESS_SQL = `SELECT w.started_at, (SELECT max(used_at) FROM lore.shared_token_uses) AS last_use_at
           FROM lore.shared_token_window w LIMIT 1`;

/** FR-124, FR-125, FR-530: whether the shared admin token may be withdrawn, and whether it is. Asking with the token itself is recorded as no use, so the question does not move `ready_at`. */
export function sharedTokenReadinessRoute(
  getPool: () => Pool | null,
): ServerRoute {
  return {
    method: "GET",
    path: READINESS_PATH,
    options: zodResponse(bearerScope("admin"), ReadinessSchema, {
      name: "SharedTokenReadiness",
      description:
        "Whether the shared admin token has gone its quiet period (`quiet_days`: 30, or LORE_SHARED_TOKEN_QUIET_DAYS) without a use since the later of the window start and the last use, and whether it is withdrawn already (lore-api's environment holds none). Asking with the shared token is not counted as a use",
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
  const quietDays = sharedTokenQuietDays();
  const now = new Date();
  const state = sharedTokenReadiness({ startedAt, lastUseAt, now, quietDays });

  return {
    ready: state.ready,
    ready_at: state.readyAt.toISOString(),
    window_started_at: startedAt.toISOString(),
    last_use_at: lastUseAt?.toISOString() ?? null,
    withdrawn: sharedTokenWithdrawn(),
    quiet_days: quietDays,
  };
}
