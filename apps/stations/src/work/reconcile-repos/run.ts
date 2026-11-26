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
import { moveToken } from "./token-mode.js";
import { mintRepoCiKey } from "../../outbound/repo-ci-key.js";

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
  const { rows } = await getPool().query<{
    workflow_moved: boolean;
    ci_auth_mode: string | null;
  }>(
    "SELECT workflow_moved, ci_auth_mode FROM lore.repos WHERE full_name = $1",
    [repo],
  );

  if (rows[0]?.ci_auth_mode === "token") {
    await moveTokenOf(repo);

    return true;
  }

  if (rows[0]?.workflow_moved) {
    return true;
  }

  return settleRepoWorkflow(repo);
}

async function moveTokenOf(repo: string): Promise<void> {
  const project = await projectFor(repo);

  await moveToken({
    tokenMoved: () => hasTokenMoved(repo),
    mint: async () => (await mintRepoCiKey(repo)).token,
    writeSecret: (name, value) => project.settings.setRepoSecret(name, value),
    recordMoved: () => recordTokenMoved(repo),
  });
}

async function hasTokenMoved(repo: string): Promise<boolean> {
  const { rows } = await getPool().query<{ token_moved: boolean }>(
    "SELECT token_moved FROM lore.repos WHERE full_name = $1",
    [repo],
  );

  return rows[0]?.token_moved === true;
}

async function recordTokenMoved(repo: string): Promise<void> {
  await getPool().query(
    "UPDATE lore.repos SET token_moved = true WHERE full_name = $1",
    [repo],
  );
}

async function settleRepoWorkflow(repo: string): Promise<boolean> {
  const project = await projectFor(repo);

  if (!(await settleWorkflowPr({ repo: project.repo, pulls: project.pulls }))) {
    return false;
  }
  await getPool().query(
    "UPDATE lore.repos SET workflow_moved = true WHERE full_name = $1",
    [repo],
  );

  return true;
}
