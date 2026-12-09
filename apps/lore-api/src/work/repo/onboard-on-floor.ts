// Hands a new onboarding to the external floor (ADR-049): the task's branch is made, and the onboard line is started on it with the ticket. The task row was created already running, so the old Floor's worker never claims it; a start that fails therefore has to fail the task itself, or the repo would look mid-onboarding forever.

import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { PgTaskStore } from "@re-cinq/lore-shared/project/tasks/task-store-pg.js";
import {
  floorClient,
  floorConfigured,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";
import {
  onboardBranchOf,
  startOnboardRun,
  type OnboardFloor,
} from "@re-cinq/lore-shared/onboard/floor-onboard.js";
import type { PgPool } from "@re-cinq/lore-shared";
import type { Pool } from "pg";
import { projectFor } from "../../outbound/project-boot.js";
import { ensureBranch } from "@re-cinq/lore-shared/project/repo/ensure-branch.js";

export interface OnboardOnFloorDeps {
  floor: OnboardFloor;
  ensureBranch(repo: string, branch: string): Promise<void>;
  failTask(taskId: string, reason: string): Promise<void>;
}

export interface FloorOnboarding {
  /** The name the repository's row holds: the run is started on it. */
  repo: string;
  /** The name GitHub was asked about, on which the branch is cut; left out, `repo`. They differ for a renamed repository whose row still holds its old name (#4341). */
  githubRepo?: string;
  taskId: string;
  ticket: string;
  /** Whether the request decided, under its lock, that this is a first onboarding; the run carries it and acts on it (#4341). */
  first?: boolean;
  credential?: string;
  startedBy: string;
}

export async function startOnboardingOnFloor(
  deps: OnboardOnFloorDeps,
  onboarding: FloorOnboarding,
): Promise<void> {
  const branch = onboardBranchOf(onboarding.taskId);

  try {
    await deps.ensureBranch(onboarding.githubRepo ?? onboarding.repo, branch);
    await startOnboardRun(deps.floor, { ...onboarding, branch });
  } catch (err) {
    await deps.failTask(
      onboarding.taskId,
      `the onboarding could not be started on the floor: ${errorMessage(err)}`,
    );
    throw err;
  }
}

/** Hands a committed onboarding to the external floor. */
export type FloorStart = (onboarding: FloorOnboarding) => Promise<void>;

/** The deployment's own floor start. Refused with 503 on a deployment with no floor: nothing else runs an onboarding, so a task created there would wait for ever. `env` is the signed-in person's GitHub environment, so the branch is cut with their token (FR-296). */
export function floorStartFor(pool: Pool, env?: NodeJS.ProcessEnv): FloorStart {
  enforceTrue(
    floorConfigured(),
    apiError(503),
    "onboarding needs the external floor, and this deployment has none",
  );

  return (onboarding) =>
    startOnboardingOnFloor(onboardOnFloorDeps(pool, env), onboarding);
}

function onboardOnFloorDeps(
  pool: Pool,
  env?: NodeJS.ProcessEnv,
): OnboardOnFloorDeps {
  const tasks = new PgTaskStore(pool);

  return {
    floor: onboardFloor(env),
    ensureBranch: async (repo, branch) =>
      ensureBranch((await projectFor(repo, env)).repo, branch),
    failTask: async (taskId, reason) => {
      if (
        await tasks.setStatusIf(taskId, "running", "failed", {
          failure_reason: reason,
        })
      ) {
        await tasks.recordEvent(taskId, "running", "failed", { error: reason });
      }
    },
  };
}

function onboardFloor(env?: NodeJS.ProcessEnv): OnboardFloor {
  return {
    runsOf: async (repo) => (await projectFor(repo, env)).runs,
    blobs: floorClient().blobs,
  };
}

/** Inside the transaction that creates the task, so the task is never seen as pending. */
export async function markRunningOnFloor(
  client: PgPool,
  taskId: string,
): Promise<void> {
  const tasks = new PgTaskStore(client);

  await tasks.setStatusIf(taskId, "pending", "running");
  await tasks.recordEvent(taskId, "pending", "running", { runner: "floor" });
}
