// A person with write asks for one repository's Lore workflow pull request now (#4340): the route checks what the sweep checks, records who asked and writes `repo.workflow_update.requested`, which the stations answer as the App. Nothing is written to GitHub while the person is served (FR-311).
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import { runInTransaction } from "@re-cinq/lore-shared";
import { PgAudit } from "@re-cinq/lore-shared/project/audit/audit-pg.js";
import { PgEventReporter } from "@re-cinq/lore-shared/project/events/event-reporter-pg.js";
import { PgGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-pg.js";
import { PgSettings } from "@re-cinq/lore-shared/project/settings/settings-pg.js";
import { repositoryMovesOn } from "../../../work/repo/repository-moves.js";
import {
  requestWorkflowUpdate,
  type WorkflowUpdateDeps,
} from "../../../work/repo/request-workflow-update.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { OkTrue } from "../../http/ok-schema.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { withPool } from "../with-pool.js";

const ResultSchema = z.object({ ok: OkTrue, repo: z.string() });

const OPTIONS = zodResponse(
  { ...bearerScope("write"), ...repoLevel("write") },
  ResultSchema,
  {
    name: "RepoWorkflowUpdate",
    status: 202,
    description:
      "Ask for the repository's Lore workflow pull request now instead of waiting for the hourly sweep. The request writes nothing to GitHub: it puts one event on the bus, and the stations open or keep the pull request as Lore's App, usually within a minute. A repository whose workflows are current, or whose pull request is already open, is left as it is. Refused with the reason for a mirror (400), a repository whose GitHub App installation is suspended or uninstalled (403) and one whose onboarding pull request has not merged (409).",
    errors: [400, 403, 409],
  },
);

/** POST /api/repos/{owner}/{repo}/workflow-update — repository level `write` (ADR-054: a commit and a pull request). */
export function workflowUpdateRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/workflow-update",
    options: OPTIONS,
    handler: withPool(getPool, serveWorkflowUpdate),
  };
}

async function serveWorkflowUpdate(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const repo = `${request.params.owner}/${request.params.repo}`;
  const { user } = principalOf(request);

  await requestWorkflowUpdate(
    depsFor(pool),
    repo,
    user ? { githubId: user.githubId, login: user.login } : null,
  );

  return h.response({ ok: true, repo }).code(202);
}

function depsFor(pool: Pool): WorkflowUpdateDeps {
  return {
    settings: new PgSettings(pool),
    installations: new PgGithubInstallations(pool),
    atomically: (work) =>
      runInTransaction(pool, (tx) =>
        work({ audit: new PgAudit(tx), report: new PgEventReporter(tx) }),
      ),
    movesOn: repositoryMovesOn(process.env),
    now: () => new Date(),
  };
}
