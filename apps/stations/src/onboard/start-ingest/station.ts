// Starts the repository's first full ingestion when onboarding ended without a pull request to merge, because nothing else would ever start one. A workflow that cannot be started is audited against the task and the run still succeeds: the gap is for a person to read, not a reason to retry.

import {
  defineStation,
  type Handle,
  type RunningStation,
} from "@re-cinq/floor-station";
import { parseGitRef } from "@re-cinq/lore-shared/floor/floor-items.js";
import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";
import {
  anyWorkflowsPermissionFailure,
  auditOnboardFailuresIfAny,
  startFirstIngest,
  type AuditWriter,
  type FirstIngest,
} from "@re-cinq/lore-shared/onboard/index.js";
import { projectFor } from "../../outbound/project-boot.js";
import { validateOnboardingAfterIngest } from "../../outbound/validate-after-ingest.js";
import { pipeline } from "../../outbound/queues.js";
import {
  afterStarterCheck,
  starterCheck,
  targetRepoOf,
  type StarterCheck,
} from "../starter-check.js";

export interface StartIngestTarget {
  /** The name the run was started on, which the repository's row and the audit rows hold. */
  repo: string;
  /** The name GitHub gives the repository now, on which the workflows are enabled and dispatched. */
  githubRepo: string;
  taskId: string;
}

export interface StartIngestDeps {
  startIngest(target: StartIngestTarget): Promise<FirstIngest>;
}

const productionDeps: StartIngestDeps = {
  startIngest: async ({ repo, githubRepo, taskId }) => {
    const project = await projectFor(githubRepo);
    const ingest = await startFirstIngest(
      project.settings,
      await project.repo.defaultBranch(),
    );
    const write: AuditWriter = (entry) => pipeline().audit.write(entry);

    await auditOnboardFailuresIfAny(
      {
        taskId,
        targetRepo: repo,
        failures: ingest.gaps,
        configFailures: [],
        workflowsPermissionDenied: anyWorkflowsPermissionFailure(ingest.gaps),
      },
      write,
    );
    await validateOnboardingAfterIngest(repo, ingest, githubRepo);

    return ingest;
  },
};

/** `githubRepo` is left out by a caller that knows the repository under one name only. */
export function startIngestHandle(
  deps: StartIngestDeps,
  githubRepo?: string,
): Handle {
  return async ({ needs }) => {
    const { repo } = parseGitRef(needs.target);

    try {
      await deps.startIngest({
        repo,
        githubRepo: githubRepo ?? repo,
        taskId: needs.task_id,
      });

      return { outcome: "success" };
    } catch (err) {
      return { outcome: "failed", error: errorMessage(err) };
    }
  };
}

/** The station as it runs: the run's starter is checked before a workflow is enabled or dispatched, and both happen on the name the check read from GitHub (#4341). */
export function checkedStartIngestHandle(
  deps: StartIngestDeps,
  check: StarterCheck,
): Handle {
  return afterStarterCheck(check, targetRepoOf, (githubRepo) =>
    startIngestHandle(deps, githubRepo),
  );
}

export function startStartIngestStation(): RunningStation {
  return defineStation(
    "onboard-start-ingest",
    checkedStartIngestHandle(productionDeps, starterCheck),
  );
}
