// The run-settled service station: started by the floor's own `internal.run.settled` event, it is how Lore hears that a run ended.
import { parsePullRequestUrl } from "@re-cinq/lore-sdk/station";
import { githubHost } from "@re-cinq/lore-shared/github-host.js";
import {
  defineStation,
  type Handle,
  type Report,
  type RunningStation,
} from "@re-cinq/floor-station";
import type { RunView } from "@re-cinq/floor-client";
import { floorClient } from "@re-cinq/lore-shared/floor/floor-client.js";
import { loreRepoOf } from "@re-cinq/lore-shared/floor/floor-items.js";
import type { CheckRunInput } from "@re-cinq/lore-shared/project/lib/github-port.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { creditFailureOf } from "@re-cinq/lore-shared/loops/credit-failure.js";
import { budgetSkipBody } from "@re-cinq/lore-shared/review/review-summary.js";
import type { ReviewPoster } from "../post-review/post-review.js";
import {
  reviewAlreadyPosted,
  reviewVisitMarker,
  signed,
} from "../post-review/post-review.js";
import { projectFor } from "../../outbound/project-boot.js";
import { taskStore } from "../../outbound/queues.js";
import { postSessionSummary } from "../../outbound/session-summary.js";
import { pausingLoopsOnCredit, type CreditPauseDeps } from "./credit-pause.js";
import { settlingLoopTickets } from "./loop-closed.js";
import { loopClosedDeps } from "./loop-closed-deps.js";
import { settlingTasks, type SettleTaskDeps } from "./settle-task.js";
import {
  agentReportsOf,
  recordingRunEpisode,
  type RunEpisodeDeps,
} from "./run-episode.js";
import {
  brokenReviewCheck,
  budgetSkipCheck,
  failedAgentVisitOf,
  isOutOfBudget,
  reviewBroke,
  startValueOf,
  type FailedAgentVisit,
} from "./run-settled.js";

export interface SettledProject extends Pick<
  ReviewPoster,
  "createReview" | "listReviews" | "listIssueComments"
> {
  pullHead(prNumber: number): Promise<Pick<PullRef, "headSha"> | null>;
  upsertCheckRun(input: CheckRunInput): Promise<void>;
}

export interface RunSettledDeps {
  run(runId: string): Promise<RunView | null>;
  failedAgentVisit(runId: string): Promise<FailedAgentVisit | null>;
  /** Whether a station of the run ran out of model credit: the loop is paused for it, and its item must not read as failed (specs/loop-pause FR4). */
  ranOutOfCredit(runId: string): Promise<boolean>;
  project(repo: string): Promise<SettledProject>;
  addLabel(repo: string, issueNumber: number, label: string): Promise<void>;
}

const SETTLED: Report = { outcome: "success" };
const ISSUE_TRIAGE_LINE = "issue-triage";

export function runSettledHandle(deps: RunSettledDeps): Handle {
  return async ({ needs }) => {
    if (needs.line_id === ISSUE_TRIAGE_LINE && needs.outcome !== "success") {
      await applyTriageFailed(deps, needs.run_id);

      return SETTLED;
    }

    if (!reviewBroke(needs.line_id, needs.outcome)) {
      return SETTLED;
    }
    const run = await deps.run(needs.run_id);
    const prUrl = run && startValueOf(run, "pr_url");

    if (prUrl) {
      await publishBrokenReview(deps, run, prUrl);
    }

    return SETTLED;
  };
}

async function applyTriageFailed(
  deps: RunSettledDeps,
  runId: string,
): Promise<void> {
  const run = await deps.run(runId);

  if (!run) {
    return;
  }
  const issueNumberStr = startValueOf(run, "issue_number");

  if (!issueNumberStr || (await deps.ranOutOfCredit(runId))) {
    return;
  }
  await deps.addLabel(
    loreRepoOf(run.repo),
    parseInt(issueNumberStr, 10),
    "triage: failed",
  );
}

async function publishBrokenReview(
  deps: RunSettledDeps,
  run: RunView,
  prUrl: string,
): Promise<void> {
  const { repo, prNumber } = parsePullRequestUrl(prUrl, githubHost());
  const project = await deps.project(repo);
  const headSha =
    startValueOf(run, "head_sha") ??
    (await project.pullHead(prNumber))?.headSha;

  if (headSha) {
    await settleBrokenReview(deps, project, { run, headSha, prNumber });
  }
}

async function settleBrokenReview(
  deps: RunSettledDeps,
  project: SettledProject,
  {
    run,
    headSha,
    prNumber,
  }: { run: RunView; headSha: string; prNumber: number },
): Promise<void> {
  const failure = await deps.failedAgentVisit(run.id);

  if (
    !isOutOfBudget(failure) ||
    !["review", "recheck"].includes(failure.nodeId)
  ) {
    await project.upsertCheckRun(brokenReviewCheck(headSha, run));

    return;
  }
  await approveWithoutReview(project, prNumber, failure);
  await project.upsertCheckRun(budgetSkipCheck(headSha, run));
}

/** A review that could not run for want of budget approves loudly, so the pull request is not blocked on an operator problem; the visit's marker keeps a redelivery from approving twice. GitHub refuses an approval from the account that opened the pull request, so the notice then lands as a COMMENT review. */
async function approveWithoutReview(
  project: SettledProject,
  prNumber: number,
  failure: FailedAgentVisit,
): Promise<void> {
  const visit = { visitId: failure.visitId, iteration: failure.iteration };

  if (await reviewAlreadyPosted(project, prNumber, reviewVisitMarker(visit))) {
    return;
  }
  const body = signed(budgetSkipBody(failure.model), visit);
  const post = (event: "APPROVE" | "COMMENT") =>
    project.createReview(prNumber, { event, body, comments: [] });

  await post("APPROVE").catch(() => post("COMMENT"));
}

const productionDeps: RunSettledDeps = {
  run: async (runId) => (await floorClient().runs.get(runId))?.run ?? null,
  failedAgentVisit: async (runId) =>
    failedAgentVisitOf(await floorClient().stationRuns.list({ run: runId })),
  ranOutOfCredit: async (runId) =>
    creditFailureOf(await floorClient().stationRuns.list({ run: runId })) !==
    null,
  project: async (repo) => {
    const { pulls, repo: repository } = await projectFor(repo);

    return {
      createReview: (prNumber, input) => pulls.createReview(prNumber, input),
      listReviews: (prNumber) => pulls.listReviews(prNumber),
      listIssueComments: (prNumber) => pulls.listIssueComments(prNumber),
      pullHead: (prNumber) => pulls.get(prNumber),
      upsertCheckRun: (input) => repository.upsertCheckRun(input),
    };
  },
  addLabel: async (repo, issueNumber, label) => {
    const { issues } = await projectFor(repo);

    await issues.addLabel(issueNumber, label);
  },
};

const taskDeps: SettleTaskDeps = {
  run: productionDeps.run,
  settle: async ({ taskId, runId, outcome, status, failureReason }) => {
    const won = await taskStore().setStatusIf(
      taskId,
      "running",
      status,
      failureReason ? { failure_reason: failureReason } : {},
    );

    if (won) {
      await taskStore().recordEvent(taskId, "running", status, {
        floor_run_id: runId,
        outcome,
      });
    }
  },
};

const episodeDeps: RunEpisodeDeps = {
  run: productionDeps.run,
  agentReports: async (runId) => {
    const floor = floorClient();

    return agentReportsOf(
      await floor.stationRuns.list({ run: runId }),
      async (hash) => {
        const stored = await floor.blobs.get(hash);

        return stored && Buffer.from(stored.bytes).toString("utf8");
      },
    );
  },
  post: postSessionSummary,
  warn: (message) => console.warn(message),
};

export const creditPauseDeps: CreditPauseDeps = {
  run: productionDeps.run,
  visits: (runId) => floorClient().stationRuns.list({ run: runId }),
  pauseLoop: async (repo, key, pause) =>
    (await projectFor(repo)).loops.pause(key, pause),
  now: () => new Date(),
};

export function startRunSettledStation(): RunningStation {
  return defineStation(
    "run-settled",
    // The pause first: the loop's re-armed tick must find a loop that ran out of credit paused. Then the task: that tick must find it settled. The episode last: memory waits on nothing a person sees.
    pausingLoopsOnCredit(
      creditPauseDeps,
      settlingTasks(
        taskDeps,
        settlingLoopTickets(
          loopClosedDeps,
          recordingRunEpisode(episodeDeps, runSettledHandle(productionDeps)),
        ),
      ),
    ),
  );
}
