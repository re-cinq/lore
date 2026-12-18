// A loop pull request's events, turned into the loop's own upkeep (specs/external-floor FR12.19): a push to the default branch and a finished check suite each ask whether the pull request is behind, conflicted or red, and judge the open run's parked wait now, or start the line again at sync-pr for a pull request whose run has settled. The retry and dead-lettering are the bus's.
import {
  LOOP_LINE,
  type LoopFloor,
} from "@re-cinq/lore-shared/backlog/floor-loop.js";
import { issueNumberFromLoopBranch } from "@re-cinq/lore-shared/backlog/loop-merge-success.js";
import {
  decideUpkeep,
  isLoopPull,
  lastUpkeepStarts,
  openRunOnBranch,
  startUpkeepRun,
  upkeepOrder,
  type UpkeepFacts,
} from "@re-cinq/lore-shared/backlog/loop-pr-upkeep.js";
import type { RunsOf } from "@re-cinq/lore-shared/project/runs/runs.js";
import {
  ciConclusionOf,
  ciJudgedSha,
  externalCheckRuns,
  loreReviewVerdict,
} from "@re-cinq/lore-shared/project/pulls/check-runs.js";
import { ownerOfIssue } from "@re-cinq/lore-shared/backlog/ticket-owner.js";
import { implementationLoopEnabled } from "@re-cinq/lore-shared/loops/implementation-loop-enabled.js";
import type { EventHandler } from "@re-cinq/lore-shared/project/events/drain-loop.js";
import {
  freshOf,
  judgeExhaustion,
  parks,
  ticketHeld,
} from "./loop-upkeep-exhaustion.js";
import type {
  IssueEvent,
  IssueRef,
} from "@re-cinq/lore-shared/project/lib/github-port.js";
import type {
  CheckRun,
  IssueComment,
  Mergeability,
  PullCommit,
  PullRef,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";

/** The repository as the upkeep reads it. */
export interface UpkeepProject {
  pulls: {
    list(): Promise<PullRef[]>;
    get(number: number): Promise<PullRef | null>;
    getMergeability(number: number): Promise<Mergeability>;
    listCommits(number: number): Promise<PullCommit[]>;
    listChecks(ref: string): Promise<CheckRun[]>;
  };
  repo: {
    defaultBranch(): Promise<string>;
    branchBehindBy?(branch: string): Promise<number | undefined>;
  };
  issues: {
    get(number: number): Promise<IssueRef | null>;
    listComments(number: number): Promise<IssueComment[]>;
    listEvents(number: number): Promise<IssueEvent[]>;
    addLabel(number: number, label: string): Promise<void>;
    comment(number: number, body: string): Promise<unknown>;
  };
  settings: { rawSettings(): Promise<unknown> };
}

/** The floor as the upkeep uses it: lines started and the loop's runs read. */
export interface UpkeepFloor extends LoopFloor {
  runsOf: RunsOf<"start" | "every" | "page">;
}

export interface LoopUpkeepDeps {
  floor(): UpkeepFloor;
  project(repo: string): Promise<UpkeepProject>;
  /** The newest loop task of the ticket: what the run carries as `task_id`. */
  latestLoopTaskByIssue(
    repo: string,
    issueNumber: number,
  ): Promise<{ id: string } | null>;
  /** Judges the parked wait of the open loop run on the pull request now. */
  judgeParked(repo: string, prNumber: number): Promise<string>;
  /** Open review threads people (not Lore) started on the pull request. */
  peopleThreads(repo: string, prNumber: number): Promise<number>;
}

const PUSH = "github.push";
const CHECK_SUITE = "github.check_suite.completed";

const REVIEW_SUBMITTED = "github.pull_request_review.submitted";
const REVIEW_COMMENT = "github.pull_request_review_comment.created";
const READY_FOR_REVIEW = "github.pull_request.ready_for_review";

export const LOOP_UPKEEP_EVENTS: readonly string[] = [
  PUSH,
  CHECK_SUITE,
  REVIEW_SUBMITTED,
  REVIEW_COMMENT,
  READY_FOR_REVIEW,
];

export function loopUpkeepHandlers(
  deps: LoopUpkeepDeps,
): Map<string, EventHandler> {
  return new Map<string, EventHandler>([
    [PUSH, onPush(deps)],
    [CHECK_SUITE, onCheckSuite(deps)],
    [REVIEW_SUBMITTED, onPullRequestEvent(deps)],
    [REVIEW_COMMENT, onPullRequestEvent(deps)],
    [READY_FOR_REVIEW, onPullRequestEvent(deps)],
  ]);
}

/** One event's repository, with its loop switched on. */
interface Scope {
  repo: string;
  project: UpkeepProject;
  deps: LoopUpkeepDeps;
}

/** Main moved: every open loop pull request based on it may now be behind or in conflict. */
function onPush(deps: LoopUpkeepDeps): EventHandler {
  return async (params) => {
    const { repo, branch } = params as { repo?: string; branch?: string };
    const scope = repo && branch ? await scopeOf(deps, repo) : null;

    if (!scope || branch !== (await defaultBranchOf(scope))) {
      return;
    }
    const { pulls } = scope.project;
    const concerned = (await pulls.list()).filter(
      (pull) => isLoopPull(pull) && (pull.baseBranch ?? branch) === branch,
    );

    await upkeepEach(scope, concerned);
  };
}

/** A check suite finished on the pull request's head: its build may be red. */
function onCheckSuite(deps: LoopUpkeepDeps): EventHandler {
  return async (params) => {
    const { repo, head_sha: headSha } = params as {
      repo?: string;
      head_sha?: string;
    };
    const scope = repo && headSha ? await scopeOf(deps, repo) : null;

    if (scope) {
      await upkeepEach(scope, await loopPulls(scope, params, headSha ?? ""));
    }
  };
}

/** A person's review, review comment or a draft made ready: the one pull request it names may now owe a fix. */
function onPullRequestEvent(deps: LoopUpkeepDeps): EventHandler {
  return async (params) => {
    const { repo, pr_number: prNumber } = params as {
      repo?: string;
      pr_number?: number;
    };
    const scope = repo && prNumber ? await scopeOf(deps, repo) : null;

    if (scope) {
      await upkeepEach(
        scope,
        await loopPulls(scope, { pr_numbers: [prNumber] }, ""),
      );
    }
  };
}

/** The suite's pull requests by number, or, when GitHub delivered the suite with none named, the open pull requests on its head. */
async function loopPulls(
  { project }: Scope,
  params: Readonly<Record<string, unknown>>,
  headSha: string,
): Promise<PullRef[]> {
  const { pulls } = project;
  const numbers = Array.isArray(params.pr_numbers)
    ? params.pr_numbers.filter((n): n is number => typeof n === "number")
    : [];
  const read =
    numbers.length > 0
      ? await Promise.all(numbers.map((n) => pulls.get(n)))
      : (await pulls.list()).filter((pull) => pull.headSha === headSha);

  return read.filter(
    (pull): pull is PullRef => pull !== null && isLoopPull(pull),
  );
}

function defaultBranchOf({ project }: Scope): Promise<string> {
  const { repo } = project;

  return repo.defaultBranch();
}

/** Nothing for a repository whose implementation loop is off: its pull requests are nobody's to rebase. */
async function scopeOf(
  deps: LoopUpkeepDeps,
  repo: string,
): Promise<Scope | null> {
  const project = await deps.project(repo);
  const { settings } = project;

  return implementationLoopEnabled(await settings.rawSettings())
    ? { repo, project, deps }
    : null;
}

/** Rebase runs one event may start per repository, the pull request upkept longest ago first (`upkeepOrder`): after a merge every open loop pull request is behind, and a pod for each at once is a stampede. The rest wait for the next push or check suite. */
export const STARTS_PER_EVENT = 3;

async function upkeepEach(scope: Scope, pulls: PullRef[]): Promise<void> {
  if (pulls.length === 0) {
    return;
  }
  const openRuns = await openLoopRuns(scope);
  const working = pulls.filter((pull) =>
    openRunOnBranch(openRuns, pull.branch),
  );
  const settled = pulls.filter((pull) => !working.includes(pull));
  const outcomes = await Promise.all([
    ...working.map((pull) => judgeOpenRun(scope, pull)),
    upkeepSettled(scope, settled),
  ]);

  console.log(
    `[stations] loop-upkeep: ${scope.repo}: ${outcomes.flat().join("; ")}`,
  );
}

/** Every open loop run of the repository, on whichever page of the floor's list: a run past the first page still works its branch. */
async function openLoopRuns({ repo, deps }: Scope) {
  return (await deps.floor().runsOf(repo)).every({
    line: LOOP_LINE,
    open: true,
  });
}

/** A run is working the branch: its parked wait hears the verdict now rather than at the next tick. */
async function judgeOpenRun(scope: Scope, pull: PullRef): Promise<string> {
  return `#${pull.number} ${await scope.deps.judgeParked(scope.repo, pull.number)}`;
}

/** No run is working these branches: each is read, a pull request whose upkeep is exhausted parks its ticket, and a run is started for the oldest few of the rest that need a rebase or a fix. */
async function upkeepSettled(
  scope: Scope,
  pulls: PullRef[],
): Promise<string[]> {
  const [needing, lineRuns] = await Promise.all([
    needingUpkeep(scope, pulls),
    loopRuns(scope),
  ]);
  const judged = await judgeExhaustion(scope.project, needing, lineRuns);
  const due = upkeepOrder(freshOf(judged), lastUpkeepStarts(lineRuns));
  const outcomes = await Promise.all([
    ...parks(scope.project, judged),
    ...starts(scope, due),
  ]);

  return [...outcomes, ...deferred(due)];
}

async function needingUpkeep(
  scope: Scope,
  pulls: readonly PullRef[],
): Promise<PullRef[]> {
  const needing = await Promise.all(
    pulls.map(async (pull) => ((await needsUpkeep(scope, pull)) ? pull : null)),
  );

  return needing.filter((pull): pull is PullRef => pull !== null);
}
function deferred(due: readonly PullRef[]): string[] {
  return due.slice(STARTS_PER_EVENT).map((pull) => `#${pull.number} deferred`);
}

function starts(scope: Scope, due: readonly PullRef[]): Promise<string>[] {
  return due
    .slice(0, STARTS_PER_EVENT)
    .map((pull) => startOutcome(scope, pull));
}

/** The loop line's runs of the repository, open and finished, newest first: where each pull request's last upkeep run is read from. */
async function loopRuns({ repo, deps }: Scope) {
  const { items: lineRuns } = await (
    await deps.floor().runsOf(repo)
  ).page({ line: LOOP_LINE }, { limit: 200 });

  return lineRuns;
}

async function startOutcome(scope: Scope, pull: PullRef): Promise<string> {
  return `#${pull.number} ${await startFor(scope, pull)}`;
}

async function needsUpkeep(scope: Scope, pull: PullRef): Promise<boolean> {
  const facts = await factsOf(scope, pull);

  return (
    decideUpkeep({ openRun: false, facts }) === "start" &&
    !(await ticketHeld(scope.project, pull, facts))
  );
}

async function factsOf(scope: Scope, pull: PullRef): Promise<UpkeepFacts> {
  const { project, repo, deps } = scope;
  const { pulls } = project;
  const [{ mergeable, state }, checks, peopleThreads, behindBy] =
    await Promise.all([
      pulls.getMergeability(pull.number),
      judgedChecks(pulls, pull.number),
      deps.peopleThreads(repo, pull.number),
      project.repo.branchBehindBy?.(pull.branch),
    ]);

  return {
    mergeState: state,
    mergeable,
    ci: checks ? ciConclusionOf(externalCheckRuns(checks)) : "none",
    review: loreReviewVerdict(checks ?? []),
    draft: pull.draft,
    peopleThreads,
    behindBy,
  };
}

/** The check runs on the commit CI judged, as the loop's waits read them: a `[skip ci]` commit on top is never mistaken for a build that did not start, and Lore's review check is read from the same commit. Null when every commit skipped CI. */
async function judgedChecks(
  pulls: UpkeepProject["pulls"],
  prNumber: number,
): Promise<CheckRun[] | null> {
  const judged = ciJudgedSha(await pulls.listCommits(prNumber));

  return judged ? pulls.listChecks(judged) : null;
}

/** The ticket's text and task ride along as on any loop run; a pull request whose ticket or task cannot be found is left for the next event. */
async function startFor(scope: Scope, pull: PullRef): Promise<string> {
  const issueNumber = issueNumberFromLoopBranch(pull.branch);
  const { repo, project, deps } = scope;
  const [issue, task] = await Promise.all([
    issueNumber === null ? null : project.issues.get(issueNumber),
    issueNumber === null ? null : deps.latestLoopTaskByIssue(repo, issueNumber),
  ]);

  if (!issue || !task) {
    return `no ${issue ? "task" : "ticket"} for ${pull.branch}: not started`;
  }
  await startUpkeepRun(deps.floor(), {
    repo,
    pull,
    issue: { number: issue.number, title: issue.title, body: issue.body },
    taskId: task.id,
    ownerId: await ownerOfIssue(project, issue),
  });

  return "upkeep run started at sync-pr";
}
