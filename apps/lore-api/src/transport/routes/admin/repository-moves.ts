import { z } from "zod";
import type { Pool } from "pg";
import type { ServerRoute } from "@hapi/hapi";
import { bearerScope } from "../../http/bearer-scope.js";
import { zodResponse } from "../../http/zod-response.js";
import { withPool } from "../with-pool.js";

const MoveSchema = z.object({
  github_repo_id: z.number().int(),
  full_name: z.string(),
  webhook_moved: z.boolean(),
  workflow_moved: z.boolean(),
  token_moved: z.boolean(),
  last_shared_token_use_at: z.string().nullable(),
  last_error: z.string().nullable(),
});

const ReportSchema = z.object({ repositories: z.array(MoveSchema) });

interface MoveProjection {
  githubId: string | number;
  fullName: string;
  webhookMoved: boolean;
  workflowMoved: boolean;
  tokenMoved: boolean;
  lastSharedTokenUseAt: Date | string | null;
  lastError: string | null;
}

const MOVES_SQL = `SELECT r.github_id AS "githubId",
       r.full_name AS "fullName",
       r.webhook_moved AS "webhookMoved",
       r.workflow_moved AS "workflowMoved",
       r.token_moved AS "tokenMoved",
       r.last_error AS "lastError",
       (SELECT max(u.used_at) FROM lore.shared_token_uses u WHERE u.github_repo_id::text = r.github_id) AS "lastSharedTokenUseAt"
  FROM lore.repos r
 WHERE r.github_id IS NOT NULL
 ORDER BY r.full_name`;

/** FR-363..FR-365, FR-367, FR-368: where each onboarded repository stands in the move off the shared token, one row per GitHub numeric id. */
export function repositoryMovesRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/admin/repository-moves",
    options: zodResponse(bearerScope("admin"), ReportSchema, {
      name: "RepositoryMoves",
      description:
        "Each onboarded repository's webhook, workflow and token move, the time of its last shared-token use and the error of its last failed step",
    }),
    handler: withPool(getPool, async (pool, _request, h) => {
      const { rows } = await pool.query<MoveProjection>(MOVES_SQL);

      return h.response({ repositories: rows.map(moveOf) });
    }),
  };
}

function moveOf(row: MoveProjection): z.infer<typeof MoveSchema> {
  const usedAt = row.lastSharedTokenUseAt;

  return {
    github_repo_id: Number(row.githubId),
    full_name: row.fullName,
    webhook_moved: row.webhookMoved,
    workflow_moved: row.workflowMoved,
    token_moved: row.tokenMoved,
    last_shared_token_use_at: usedAt ? new Date(usedAt).toISOString() : null,
    last_error: row.lastError ?? null,
  };
}
