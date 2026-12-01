// Binds the reconciliation job to the ports this process holds (composition root).
import { getPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { projectFor } from "../../outbound/project-boot.js";
import { settleTestsWorkflow, settleWorkflowPr } from "./workflow-pr.js";
import { settings } from "../../outbound/queues.js";
import {
  loreApiTarget,
  postReconcile,
} from "../../outbound/lore-api-client.js";
import { reconcileRepos } from "./reconcile-repos.js";
import { dropSharedSecret, moveToken } from "./token-mode.js";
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
    dropSecret: dropWithdrawnSecret,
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
    return recordingLastError(repo, "token", async () => {
      await moveTokenOf(repo);

      return true;
    });
  }

  if (rows[0]?.workflow_moved) {
    return settleRecordedWorkflow(repo);
  }

  return recordingLastError(repo, "workflow", () => settleRepoWorkflow(repo));
}

type MoveStep = "workflow" | "token" | "secret";

// FR-368: a step records its failure in lore.repos.last_error under its own prefix, and its success clears only an error carrying that prefix, so lore-api's errors and the other step's survive.
async function recordingLastError(
  repo: string,
  step: MoveStep,
  run: () => Promise<boolean>,
): Promise<boolean> {
  let moved: boolean;

  try {
    moved = await run();
  } catch (error) {
    await setStepError(repo, step, error);
    throw error;
  }
  await clearStepError(repo, step);

  return moved;
}

async function setStepError(
  repo: string,
  step: MoveStep,
  error: unknown,
): Promise<void> {
  await getPool().query(
    "UPDATE lore.repos SET last_error = $2 WHERE full_name = $1",
    [repo, `${step}: ${String(error)}`],
  );
}

async function clearStepError(repo: string, step: MoveStep): Promise<void> {
  await getPool().query(
    "UPDATE lore.repos SET last_error = NULL WHERE full_name = $1 AND last_error LIKE $2",
    [repo, `${step}: %`],
  );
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

// FR-486: only an identity repository's secret is left over; on a token install it holds the repository's own CI token (FR-253). A recorded deletion is the one row read of FR-243.
async function dropWithdrawnSecret(repo: string): Promise<void> {
  const { rows } = await getPool().query<{
    ci_auth_mode: string | null;
    ingest_secret_deleted: boolean;
  }>(
    "SELECT ci_auth_mode, ingest_secret_deleted FROM lore.repos WHERE full_name = $1",
    [repo],
  );

  if (rows[0]?.ci_auth_mode !== "identity" || rows[0].ingest_secret_deleted) {
    return;
  }
  await recordingLastError(repo, "secret", async () => {
    await dropSharedSecret({
      deleteSecret: async (name) =>
        (await projectFor(repo)).settings.deleteRepoSecret(name),
      recordDeleted: () => recordSecretDeleted(repo),
    });

    return true;
  });
}

async function recordSecretDeleted(repo: string): Promise<void> {
  await getPool().query(
    "UPDATE lore.repos SET ingest_secret_deleted = true WHERE full_name = $1",
    [repo],
  );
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

// FR-249e: a row recorded as moved is still asked about its lore-tests.yml, one content read a run. It loses the record only once that file is known to read the secret, so a read that failed leaves a moved repository moved. Only then is the failure written to last_error, and a write that fails does not replace the error it was recording.
async function settleRecordedWorkflow(repo: string): Promise<boolean> {
  const project = await projectFor(repo);
  const deps = { repo: project.repo, pulls: project.pulls };
  const stale: string[] = [];

  try {
    return await settleTestsWorkflow(deps, async () => {
      await takeBackWorkflowMoved(repo);
      stale.push(repo);
    });
  } catch (error) {
    if (stale.length > 0) {
      await setStepError(repo, "workflow", error).catch(() => undefined);
    }
    throw error;
  }
}

async function takeBackWorkflowMoved(repo: string): Promise<void> {
  await getPool().query(
    "UPDATE lore.repos SET workflow_moved = false WHERE full_name = $1",
    [repo],
  );
}
