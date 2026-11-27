import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
// FR-135, FR-256: how many repositories are still on the shared webhook secret and how many have a workflow not yet moved, read from lore.repos on each scrape.

import type { Pool } from "pg";
import { observeRepoMoveCounts } from "@re-cinq/lore-shared/otel/metrics.js";

const MOVE_COUNTS_SQL = `SELECT count(*) FILTER (WHERE NOT webhook_moved)::int AS webhook_unmoved,
       count(*) FILTER (WHERE NOT workflow_moved)::int AS workflow_unmoved
  FROM lore.repos`;

export function registerRepoMoveGauges(getPool: () => Pool | null): void {
  observeRepoMoveCounts(async () => {
    const pool = getPool();

    enforceTrue(pool, Error, "no database");
    const { rows } = await pool.query<{
      webhook_unmoved: number;
      workflow_unmoved: number;
    }>(MOVE_COUNTS_SQL);

    return {
      webhookUnmoved: Number(rows[0]?.webhook_unmoved ?? 0),
      workflowUnmoved: Number(rows[0]?.workflow_unmoved ?? 0),
    };
  });
}
