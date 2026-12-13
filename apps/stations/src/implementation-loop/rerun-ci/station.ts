// Re-runs the failed GitHub Actions jobs of a loop branch once, when every red check is a first-attempt job, so a flaky job costs no agent round.

import {
  defineStation,
  type Handle,
  type RunningStation,
} from "@re-cinq/floor-station";
import { parseGitRef } from "@re-cinq/lore-shared/floor/floor-items.js";
import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";
import {
  ciJudgedSha,
  externalCheckRuns,
  failedCheckRuns,
} from "@re-cinq/lore-shared/project/pulls/check-runs.js";
import { projectFor } from "../../outbound/project-boot.js";
import { openPullOn } from "../open-pull-on-branch.js";

const ACTIONS_APP = "github-actions";

export interface RerunCiDeps {
  /** The branch's failed checks; a check another app runs has no job id. */
  failedJobs(repo: string, branch: string): Promise<{ jobId: number | null }[]>;
  jobRun(
    repo: string,
    jobId: number,
  ): Promise<{ runId: number; runAttempt: number }>;
  rerunFailedJobs(repo: string, runId: number): Promise<void>;
}

const productionDeps: RerunCiDeps = {
  failedJobs: async (repo, branch) => {
    const { pulls } = await projectFor(repo);
    const open = await openPullOn(pulls, branch);

    if (!open) {
      return [];
    }
    const sha = ciJudgedSha(await pulls.listCommits(open.number));
    const checks = sha ? await pulls.listChecks(sha) : [];

    return failedCheckRuns(externalCheckRuns(checks)).map((check) => ({
      jobId: check.app === ACTIONS_APP ? (check.id ?? null) : null,
    }));
  },
  jobRun: async (repo, jobId) => (await projectFor(repo)).pulls.jobRun(jobId),
  rerunFailedJobs: async (repo, runId) =>
    (await projectFor(repo)).pulls.rerunFailedJobs(runId),
};

export function rerunCiHandle(deps: RerunCiDeps): Handle {
  return async ({ needs }) => {
    const { repo, branch } = parseGitRef(needs.target);

    try {
      const runIds = await rerunnableRunIds(deps, repo, branch);

      if (!runIds) {
        return { outcome: "changes_requested" };
      }
      await Promise.all(runIds.map((id) => deps.rerunFailedJobs(repo, id)));

      return { outcome: "rerun" };
    } catch (err) {
      return { outcome: "failed", error: errorMessage(err) };
    }
  };
}

/** The workflow runs to re-run, or null when any failure is not a first-attempt Actions job. */
async function rerunnableRunIds(
  deps: RerunCiDeps,
  repo: string,
  branch: string,
): Promise<number[] | null> {
  const jobIds = (await deps.failedJobs(repo, branch)).map((job) => job.jobId);

  if (jobIds.length === 0 || jobIds.includes(null)) {
    return null;
  }
  const runs = await Promise.all(
    jobIds.map((jobId) => deps.jobRun(repo, jobId as number)),
  );

  return runs.some((run) => run.runAttempt !== 1)
    ? null
    : [...new Set(runs.map((run) => run.runId))];
}

export function startRerunCiStation(): RunningStation {
  return defineStation("loop-rerun-ci", rerunCiHandle(productionDeps));
}
