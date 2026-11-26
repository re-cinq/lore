// Binds the reconciliation job to the ports this process holds (composition root).
import { getPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { projectFor } from "../../outbound/project-boot.js";
import { settleWorkflowPr } from "./workflow-pr.js";
import { settings } from "../../outbound/queues.js";
import {
  loreApiTarget,
  postReconcile,
} from "../utopia-backfill-tick/lore-api-backfill.js";
import { reconcileRepos } from "./reconcile-repos.js";

export const NO_LORE_API =
  "no LORE_API_URL configured: the repository moves run in lore-api";

export async function runReconcileRepos(): Promise<string> {
  const target = loreApiTarget();

  if (!target) {
    return NO_LORE_API;
  }

  return reconcileRepos({
    repos: async () =>
      (await settings().onboardedRepos()).map((repo) => repo.full_name).sort(),
    reconcile: (repo) => postReconcile(target, repo),
    workflow: workflowMoved,
    log: (line) => console.log(`[reconcile-repos] ${line}`),
  });
}

async function workflowMoved(repo: string): Promise<boolean> {
  const pool = getPool();
  const { rows } = await pool.query<{ workflow_moved: boolean }>(
    "SELECT workflow_moved FROM lore.repos WHERE full_name = $1",
    [repo],
  );

  if (rows[0]?.workflow_moved) {
    return true;
  }
  const project = await projectFor(repo);

  if (!(await settleWorkflowPr({ repo: project.repo, pulls: project.pulls }))) {
    return false;
  }
  await pool.query(
    "UPDATE lore.repos SET workflow_moved = true WHERE full_name = $1",
    [repo],
  );

  return true;
}
