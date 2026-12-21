import {
  ciConclusionOf,
  ciJudgedSha,
  externalCheckRuns,
} from "@re-cinq/lore-shared";
import type { PeopleReview, PeopleThread } from "./people-threads.js";
import {
  explainFailedChecks,
  loreCheckName,
  loreReviewVerdict,
} from "@re-cinq/lore-shared/project/pulls/check-runs.js";
import type { CheckRun } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { decidePrReady, type PrReadyInput } from "./decide-ready.js";
import { settleAnsweredThreads } from "./answered-threads.js";
import {
  decideCiReady,
  redFeedback,
  type CiCheckVerdict,
} from "./decide-ci.js";
import {
  LOOP_BLUEPRINT,
  type LoopRunSlice,
  type ParkedReport,
  type PrReadyCheckDeps,
} from "./sweep-contract.js";

/** The end-of-line wait: the branch against main, CI, Lore's review and the review threads. Every read runs together — they are independent, and this job sweeps every parked run on a tick. */
export async function prReportForRun(
  run: LoopRunSlice,
  deps: PrReadyCheckDeps,
): Promise<ParkedReport | null> {
  const judged = await judgeable(run, deps);

  if (!judged) {
    return null;
  }
  const evidence = await prEvidence(run, deps, judged);

  return parkedReport(decidePrReady(decisionInput(evidence)), (reason) =>
    feedbackFor(reason, { run, deps, judged, ...evidence }),
  );
}

/** The verdict reads a review's submission as the time a person last spoke. */
function decisionInput({
  peopleReviews,
  ...evidence
}: PrEvidence): PrReadyInput {
  return {
    ...evidence,
    peopleThreads: [
      ...evidence.peopleThreads,
      ...peopleReviews.map(({ submittedAt }) => ({
        lastCommentAt: submittedAt,
      })),
    ],
  };
}

interface FeedbackRead {
  run: LoopRunSlice;
  deps: PrReadyCheckDeps;
  judged: { prNumber: number; headSha: string };
  checks: CheckRun[];
  peopleThreads: readonly PeopleThread[];
  peopleReviews: readonly PeopleReview[];
}

/** What the fix is handed for the reason it was sent: the failed checks of a red build, or the findings of Lore's review and the sha it judged. */
async function feedbackFor(
  reason: string,
  read: FeedbackRead,
): Promise<Record<string, unknown>> {
  if (reason === "ci_red") {
    return { ...redFeedback(read.checks, read.judged.headSha) };
  }

  if (reason === "review_changes_requested_by_people") {
    return {
      people_threads: JSON.stringify(read.peopleThreads.map(forFix)),
      people_reviews: JSON.stringify(read.peopleReviews),
    };
  }

  return reason === "review_changes_requested" ? reviewFeedbackOf(read) : {};
}

function forFix({
  threadId,
  commentId,
  lastCommentId,
  path,
  line,
  comments,
}: PeopleThread) {
  return { threadId, commentId, lastCommentId, path, line, comments };
}

async function reviewFeedbackOf({
  run,
  deps,
  judged,
}: FeedbackRead): Promise<Record<string, unknown>> {
  return {
    review_feedback_sha: judged.headSha,
    review_feedback: await deps.loreReviewFeedback(run.repo, judged.prNumber),
  };
}

/** The six independent reads a settled pull request is judged on, as the verdict takes them, with the checks explained. */
type PrEvidence = Omit<PrReadyInput, "peopleThreads"> & {
  checks: CheckRun[];
  peopleThreads: readonly PeopleThread[];
  peopleReviews: readonly PeopleReview[];
};

async function prEvidence(
  run: LoopRunSlice,
  deps: PrReadyCheckDeps,
  judged: { prNumber: number; headSha: string },
): Promise<PrEvidence> {
  const read = await readPrFacts(run, deps, judged);
  const checks = await explainedChecks(
    run.repo,
    withoutOwnCheck(read.checks),
    deps,
  );

  return {
    ...read,
    checks,
    ci: ciConclusionOf(checks),
    review: loreReviewVerdict(checks),
    fixReviewDeclined: run.args.fix_review_declined_sha === judged.headSha,
  };
}

async function readPrFacts(
  run: LoopRunSlice,
  deps: PrReadyCheckDeps,
  judged: { prNumber: number; headSha: string },
) {
  const [build, branch, people] = await Promise.all([
    readBuild(run, deps, judged),
    readBranch(run, deps, judged.prNumber),
    readPeople(run, deps, judged.prNumber),
  ]);

  return { ...build, ...branch, ...people };
}

async function readBuild(
  run: LoopRunSlice,
  deps: PrReadyCheckDeps,
  judged: { prNumber: number; headSha: string },
) {
  const [checks, threads, openReviewRunCount, hasCiHistory] = await Promise.all(
    [
      deps.listChecks(run.repo, judged.headSha),
      deps.listReviewThreads(run.repo, judged.prNumber),
      deps.countOpenReviewRuns(run.repo, judged.prNumber),
      deps.hasCiHistory(run.repo),
    ],
  );
  const settled = await settleAnsweredThreads(run, deps, judged, threads);

  return { checks, threads: settled, openReviewRunCount, hasCiHistory };
}

/** Where the branch stands against main: what sends it to the sync before CI is read. */
async function readBranch(
  run: LoopRunSlice,
  deps: PrReadyCheckDeps,
  prNumber: number,
) {
  const [mergeable, mergeState, behindBy, draft] = await Promise.all([
    deps.prMergeable(run.repo, prNumber),
    deps.prMergeState(run.repo, prNumber),
    deps.prBehindBy?.(run.repo, prNumber),
    deps.prDraft?.(run.repo, prNumber),
  ]);

  return { mergeable, mergeState, behindBy, draft };
}

/** The threads a person left last, and the time they are judged at. */
async function readPeople(
  run: LoopRunSlice,
  deps: PrReadyCheckDeps,
  prNumber: number,
) {
  const [peopleThreads = [], peopleReviews = []] = await Promise.all([
    deps.prPeopleThreads?.(run.repo, prNumber),
    deps.prPeopleReviews?.(run.repo, prNumber, readReviewIds(run.args)),
  ]);

  return {
    peopleThreads,
    peopleReviews,
    now: judgedAt(deps),
  };
}

/** The reviews an earlier brief of this run carried to a fix, by id. */
function readReviewIds(args: Record<string, unknown>): number[] {
  const ids = args.read_review_ids;

  return Array.isArray(ids)
    ? ids.filter((id): id is number => typeof id === "number")
    : [];
}

function judgedAt(deps: PrReadyCheckDeps): string {
  return deps.now?.() ?? new Date().toISOString();
}

type ParkableVerdict =
  | { kind: "ready" }
  | { kind: "wait" }
  | {
      kind: "blocked" | "parked";
      reason: string;
      outcome: ParkedReport["outcome"];
    };

type FeedbackByReason = (
  reason: string,
) => Record<string, unknown> | Promise<Record<string, unknown>>;

/** A verdict as the parked node hears it: ready, blocked with its reason and what the fix needs, or nothing while the pull request is still moving. */
export async function parkedReport(
  verdict: ParkableVerdict,
  feedback: FeedbackByReason,
): Promise<ParkedReport | null> {
  if (verdict.kind === "ready") {
    return { outcome: "success", args: {} };
  }

  if (verdict.kind === "wait") {
    return null;
  }

  return {
    outcome: verdict.outcome,
    args: { reason: verdict.reason, ...(await feedback(verdict.reason)) },
  };
}

/** The per-round wait: CI alone decides, and only the checks the repo itself publishes count — a run must not wait on the review check Lore has not started while the PR is still a draft. */
export async function ciReportForRun(
  run: LoopRunSlice,
  deps: PrReadyCheckDeps,
): Promise<ParkedReport | null> {
  const judged = await judgeable(run, deps);
  const evidence = await ciEvidence(run, deps, judged);
  const verdict = decideCiReady({
    ...evidence,
    judgedSha: judged?.headSha ?? null,
    lastReportedSha: lastReportedSha(run.args),
  });

  return ciReport(verdict);
}

/** What a round is judged on: the repo's own checks, whether it runs CI at all, and whether GitHub will build the PR. The three are independent reads and go together. */
async function ciEvidence(
  run: LoopRunSlice,
  deps: PrReadyCheckDeps,
  judged: { headSha: string } | null,
) {
  const prNumber = Number(run.args.pr_number) || 0;
  const [checks, hasCiHistory, mergeable] = await Promise.all([
    judged ? deps.listChecks(run.repo, judged.headSha) : [],
    deps.hasCiHistory(run.repo),
    prNumber ? deps.prMergeable(run.repo, prNumber) : null,
  ]);
  const external = externalCheckRuns(checks);

  return {
    checks: await explainedChecks(run.repo, external, deps),
    hasCiHistory,
    mergeable,
  };
}

/** The loop's own status check is in progress for as long as the run is, so a wait that counted it would wait on itself forever. The review checks stay: waiting on those is the point. */
function withoutOwnCheck(checks: CheckRun[]): CheckRun[] {
  const own = loreCheckName(LOOP_BLUEPRINT);

  return checks.filter((run) => run.name !== own);
}

/** The shared explainer, bound to this sweep's job reader. */
export function explainedChecks(
  repo: string,
  checks: CheckRun[],
  deps: Pick<PrReadyCheckDeps, "failedJob">,
): Promise<CheckRun[]> {
  return explainFailedChecks(checks, (jobId) => deps.failedJob(repo, jobId));
}

/** The round verdict as the parked node hears it; a wait is silence. */
function ciReport(verdict: CiCheckVerdict): ParkedReport | null {
  if (verdict.kind === "wait") {
    return null;
  }

  return verdict.kind === "ready"
    ? { outcome: "success", args: {} }
    : {
        outcome: verdict.outcome,
        args: { reason: verdict.reason, ...verdict.feedback },
      };
}

/** The sha a red verdict was last reported for on this run, from its args. */
function lastReportedSha(args: Record<string, unknown>): string | null {
  const sha = args.ci_feedback_sha;

  return typeof sha === "string" && sha.length > 0 ? sha : null;
}

// The PR this run is parked on, and the commit to judge it by — or null when there is nothing to judge. A run with no `pr_number` never got that far; a PR with no judgeable commit has nothing CI was ever going to check.
export async function judgeable(
  run: LoopRunSlice,
  deps: PrReadyCheckDeps,
): Promise<{ prNumber: number; headSha: string } | null> {
  const prNumber = Number(run.args.pr_number) || 0;

  if (!prNumber) {
    console.log(
      `[pr-ready-check] run ${run.id} parked with no pr_number — skipped`,
    );

    return null;
  }
  const headSha = ciJudgedSha(await deps.listPrCommits(run.repo, prNumber));

  return headSha ? { prNumber, headSha } : null;
}
