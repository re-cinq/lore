// Binds the reconciliation job to the ports this process holds (composition root).
import { getPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { projectFor } from "../../outbound/project-boot.js";
import { settings } from "../../outbound/queues.js";
import {
  loreApiTarget,
  postReconcile,
} from "../../outbound/lore-api-client.js";
import type { SweepContext } from "../lib/station.js";
import { passOrder } from "./pass-order.js";
import { reconcileRepos, type WorkflowPass } from "./reconcile-repos.js";
import { recordingLastError } from "./step-error.js";
import { dropSharedSecret, moveToken } from "./token-mode.js";
import { mintRepoCiKey } from "../../outbound/repo-ci-key.js";
import { updateRepoWorkflows, workflowRow } from "./workflow-step.js";

export const NO_LORE_API =
  "no LORE_API_URL configured: the repository moves run in lore-api";

/** The time that numbers a pass (FR-682): the tick's own, which the scheduler puts on the event as `tick_at`, so every delivery of one tick visits in the same order however late it runs. A run no tick started (a manual one), and a tick emitted before the event carried its time, take the clock. */
export function passTime(ctx: Pick<SweepContext, "event"> | undefined): Date {
  const { tick_at: slot } = ctx?.event?.params ?? {};
  const tick = new Date(String(slot));

  return Number.isNaN(tick.getTime()) ? new Date() : tick;
}

export async function runReconcileRepos(
  ctx?: Pick<SweepContext, "event">,
): Promise<string> {
  const target = loreApiTarget();

  if (!target) {
    return NO_LORE_API;
  }

  return reconcileRepos({
    repos: () => reposInPassOrder(passTime(ctx)),
    reconcile: (repo) => postReconcile(target, repo),
    workflow: workflowMoved,
    dropSecret: dropWithdrawnSecret,
    log: (line) => console.log(`[reconcile-repos] ${line}`),
  });
}

/** Every onboarded repository (onboarding pull request merged, no mirror, an active installation), those without a recorded `workflow` error first (#4340). */
async function reposInPassOrder(at: Date): Promise<string[]> {
  const repos = (await settings().onboardedRepos())
    .map((repo) => repo.full_name)
    .sort();
  const { rows } = await getPool().query<{ full_name: string }>(
    "SELECT full_name FROM lore.repos WHERE last_error LIKE $1",
    ["workflow: %"],
  );

  return passOrder(repos, new Set(rows.map((row) => row.full_name)), at);
}

/** The workflow step of one repository. With the moves off it is the update case alone: no credential is touched. With them on, a token-mode repository's move is its own CI token (FR-253), and every repository gets the update case. */
async function workflowMoved(
  repo: string,
  pass: WorkflowPass,
): Promise<boolean> {
  if (pass.movesOn && (await workflowRow(repo)).mode === "token") {
    return tokenRepoMoved(repo, pass);
  }

  return (await updateRepoWorkflows(repo, pass)).moved;
}

/** The token step and the update case are steps of their own, each under its own `last_error` prefix: a secret that could not be written does not hold the workflow update back, and still fails the repository. */
async function tokenRepoMoved(
  repo: string,
  pass: WorkflowPass,
): Promise<boolean> {
  const [token] = await Promise.allSettled([
    recordingLastError(repo, "token", async () => {
      await moveTokenOf(repo);

      return true;
    }),
  ]);

  await updateRepoWorkflows(repo, pass);

  if (token.status === "rejected") {
    throw token.reason;
  }

  return true;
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
