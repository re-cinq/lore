// A repository set up by hand is marked onboarded here, so its loops may start work.
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { OkTrue } from "../../http/ok-schema.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { withPool } from "../with-pool.js";
import { enforceRepoRow } from "../loops/loop-switch.js";
import { PgAudit } from "@re-cinq/lore-shared/project/audit/audit-pg.js";

const OPTIONS = zodResponse(
  {
    ...bearerScope("admin"),
    ...repoLevel("admin"),
    validate: { payload: zodValidate(z.object({}).strict()) },
  },
  z.object({ ok: OkTrue }),
  {
    name: "RepoMarkOnboarded",
    description:
      "Mark a repository set up by hand as onboarded, so its loops may start work; recorded in the audit log with the acting person.",
    errors: [403, 404],
  },
);

export function markOnboardedRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "PUT",
    path: "/api/repos/{owner}/{repo}/onboarded",
    options: OPTIONS,
    handler: withPool(getPool, serveOnboarded),
  };
}

async function serveOnboarded(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const repo = `${request.params.owner}/${request.params.repo}`;
  const actor = principalOf(request).user?.login ?? "lore";

  await enforceRepoRow(pool, repo);
  await pool.query(
    "UPDATE lore.repos SET onboarding_pr_merged = true WHERE full_name = $1",
    [repo],
  );
  await new PgAudit(pool).write({
    event_type: "repo_marked_onboarded",
    repo,
    actor,
    payload: {},
  });

  return h.response({ ok: true as const }).code(200);
}
