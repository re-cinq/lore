// The auto-merge loop's wait (specs/protected-branch-merge): what a pull request is judged on before Lore approves and merges it. The wait fixes nothing and asks nothing of an agent; a pull request that is not ready is waited out until the loop that opened it has put it right.
import {
  ciConclusionOf,
  ciJudgedSha,
  externalCheckRuns,
  type Project,
} from "@re-cinq/lore-shared";
import { autoMergeMinAgeHours } from "@re-cinq/lore-shared/loops/loop-enabled.js";
import { loreReviewVerdict } from "@re-cinq/lore-shared/project/pulls/check-runs.js";
import type {
  PullRef,
  ReviewThread,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import {
  decideMergeReady,
  type MergeReadyInput,
} from "./decide-merge-ready.js";
import type {
  LoopRunSlice,
  ParkedReport,
  PrReadyCheckDeps,
} from "./sweep-contract.js";

/** The reads only the auto-merge wait makes, beside the sweep's own. */
export interface MergeWaitReads {
  /** When the pull request was opened, whether it conflicts with its base, and whether its base branch wants every conversation resolved. */
  pullFacts(repo: string, number: number): Promise<PullFacts>;
  minAgeHours(repo: string): Promise<number>;
  now(): number;
  /** Puts a pull request that is behind the default branch up to date by merging the default branch into its head, so the checks judged are those of the merge. `current`: nothing to do; `updated`: a new head, whose checks are yet to run; `held`: behind and not updatable, recorded as the "behind main" hold. */
  syncWithBase?(
    repo: string,
    number: number,
    headSha: string,
  ): Promise<BaseSync>;
}

export type BaseSync = "current" | "updated" | "held";

export interface PullFacts {
  createdAt: string | null;
  mergeable: boolean | null;
  /** True where the base branch's rule wants every conversation resolved: GitHub then refuses the merge on an unresolved thread a later push made outdated, so the wait counts it too. */
  countsOutdatedThreads?: boolean;
}

export type MergeWaitDeps = Pick<
  PrReadyCheckDeps,
  | "listPrCommits"
  | "listChecks"
  | "hasCiHistory"
  | "listReviewThreads"
  | "countOpenReviewRuns"
> &
  MergeWaitReads;

const HOUR_MS = 60 * 60 * 1000;

/** Success once the pull request is ready; null while anything still holds it. */
export async function mergeReportForRun(
  run: LoopRunSlice,
  deps: MergeWaitDeps,
): Promise<ParkedReport | null> {
  const prNumber = Number(run.args.pr_number) || 0;
  const headSha = ciJudgedSha(await deps.listPrCommits(run.repo, prNumber));

  if (!prNumber || !headSha) {
    return null;
  }

  if (!(await headIsCurrent(run.repo, { prNumber, headSha }, deps))) {
    return null;
  }
  const verdict = decideMergeReady(
    await mergeInput(run.repo, deps, { prNumber, headSha }),
  );

  return verdict.kind === "ready" ? { outcome: "success", args: {} } : null;
}

async function headIsCurrent(
  repo: string,
  pr: { prNumber: number; headSha: string },
  deps: Pick<MergeWaitDeps, "syncWithBase">,
): Promise<boolean> {
  const sync =
    (await deps.syncWithBase?.(repo, pr.prNumber, pr.headSha)) ?? "current";

  return sync === "current";
}

async function mergeInput(
  repo: string,
  deps: MergeWaitDeps,
  pr: { prNumber: number; headSha: string },
): Promise<MergeReadyInput> {
  const read = await readMergeFacts(repo, deps, pr);

  return {
    mergeable: read.facts.mergeable,
    ci: ciConclusionOf(externalCheckRuns(read.checks)),
    hasCiHistory: read.hasCiHistory,
    unresolvedThreads: holdingThreads(read.threads, read.facts).length,
    openReviewRuns: read.openReviewRuns,
    review: loreReviewVerdict(read.checks),
    ageHours: ageHours(read.facts.createdAt, deps.now()),
    minAgeHours: read.minAgeHours,
  };
}

async function readMergeFacts(
  repo: string,
  deps: MergeWaitDeps,
  { prNumber, headSha }: { prNumber: number; headSha: string },
) {
  const [checks, threads, openReviewRuns, hasCiHistory, facts, minAgeHours] =
    await Promise.all([
      deps.listChecks(repo, headSha),
      deps.listReviewThreads(repo, prNumber),
      deps.countOpenReviewRuns(repo, prNumber),
      deps.hasCiHistory(repo),
      deps.pullFacts(repo, prNumber),
      deps.minAgeHours(repo),
    ]);

  return { checks, threads, openReviewRuns, hasCiHistory, facts, minAgeHours };
}

/** An outdated thread holds the wait only where the base branch's rule makes GitHub count it; elsewhere a push that moved the code on answers it, as before. */
function holdingThreads(
  threads: readonly ReviewThread[],
  facts: Pick<PullFacts, "countsOutdatedThreads">,
): ReviewThread[] {
  const unresolved = threads.filter((t) => !t.isResolved);

  return facts.countsOutdatedThreads
    ? unresolved
    : unresolved.filter((t) => !t.isOutdated);
}

/** A pull request whose opening time GitHub did not answer is treated as old enough: the age guards against merging too soon, not against a read that failed. */
function ageHours(createdAt: string | null, now: number): number {
  return createdAt ? (now - Date.parse(createdAt)) / HOUR_MS : Infinity;
}

type MergeProjectOf = (
  repo: string,
) => Promise<Pick<Project, "pulls" | "settings" | "repo">>;

type BaseRule = Awaited<ReturnType<Project["pulls"]["getBranchRule"]>>;
type RuleOf = (baseBranch: string) => Promise<BaseRule>;
type SyncProject = Pick<Project, "pulls" | "repo"> & { ruleOf: RuleOf };

/** The reads only the auto-merge wait makes, through the sweep's per-repo cache. Build them once per sweep: they read a base branch's rule once for every pull request on it. */
export function mergeReads(projectOf: MergeProjectOf): MergeWaitReads {
  const rules = branchRules(projectOf);

  return {
    pullFacts: async (repo, number) =>
      pullFactsOf((await projectOf(repo)).pulls, rules(repo), number),
    minAgeHours: async (repo) =>
      autoMergeMinAgeHours(
        await (await projectOf(repo)).settings.rawSettings(),
      ),
    now: () => Date.now(),
    syncWithBase: async (repo, number, headSha) => {
      const { pulls, repo: git } = await projectOf(repo);
      const project = { pulls, repo: git, ruleOf: rules(repo) };

      return syncWithBase(project, repo, number, headSha);
    },
  };
}

/** A rule belongs to its branch, not to a pull request, so it is read once per repository and branch for as long as these reads live. A read that failed is kept too: every pull request on that branch gets the same answer in one sweep. */
function branchRules(projectOf: MergeProjectOf): (repo: string) => RuleOf {
  const read = new Map<string, Promise<BaseRule>>();

  return (repo) => (baseBranch) => {
    const key = `${repo}@${baseBranch}`;
    const rule =
      read.get(key) ??
      projectOf(repo).then(({ pulls }) => pulls.getBranchRule(baseBranch));

    read.set(key, rule);

    return rule;
  };
}

const BEHIND_MAIN = { reason: "base_behind", detail: "main" } as const;

async function syncWithBase(
  project: SyncProject,
  repo: string,
  number: number,
  headSha: string,
): Promise<BaseSync> {
  const pull = await project.pulls.get(number);

  if (!pull) {
    return "current";
  }
  const state = await behindUnsyncedBase(project, pull);

  return state === "current"
    ? "current"
    : settleBehindPull(project.pulls, { repo, number, headSha }, pull, state);
}

// An unknown distance (compare failed, e.g. a fork's branch) is not "current".
async function behindUnsyncedBase(
  project: Pick<SyncProject, "repo" | "ruleOf">,
  pull: Pick<PullRef, "branch" | "baseBranch">,
): Promise<"current" | "behind" | "unknown"> {
  const behindBy = await project.repo.branchBehindBy(pull.branch);

  if (
    behindBy === 0 ||
    (await baseRequiresUpToDate(project.ruleOf, pull.baseBranch))
  ) {
    return "current";
  }

  return behindBy === undefined ? "unknown" : "behind";
}

async function baseRequiresUpToDate(
  ruleOf: RuleOf,
  baseBranch: string | undefined,
): Promise<boolean> {
  if (!baseBranch) {
    return false;
  }

  return (await ruleOf(baseBranch)).requiresUpToDate === true;
}

async function settleBehindPull(
  pulls: Pick<Project["pulls"], "updateBranch">,
  target: { repo: string; number: number; headSha: string },
  pull: Pick<PullRef, "headRepo" | "headSha">,
  state: "behind" | "unknown",
): Promise<"updated" | "held"> {
  if (state !== "behind" || !sameRepoPull(pull, target.repo)) {
    return recordBehindMain(target.repo, target.number);
  }
  const sha = pull.headSha ?? target.headSha;
  const update = await pulls.updateBranch(target.number, sha, "MERGE");

  return update.updated
    ? "updated"
    : recordBehindMain(target.repo, target.number);
}

function sameRepoPull(pull: Pick<PullRef, "headRepo">, repo: string): boolean {
  return !pull.headRepo || pull.headRepo.toLowerCase() === repo.toLowerCase();
}

async function recordBehindMain(repo: string, number: number): Promise<"held"> {
  const { pipeline } = await import("../../outbound/queues.js");

  await pipeline().prBlockedReasons.record(repo, number, BEHIND_MAIN);

  return "held";
}

async function pullFactsOf(
  pulls: Pick<Project["pulls"], "get">,
  ruleOf: RuleOf,
  number: number,
): Promise<PullFacts> {
  const pull = await pulls.get(number);

  return {
    createdAt: pull?.createdAt ?? null,
    mergeable: pull?.mergeable ?? null,
    countsOutdatedThreads: await baseWantsThreadsResolved(
      ruleOf,
      pull?.baseBranch,
    ),
  };
}

/** A rule that cannot be read counts no outdated thread and is logged: the read is a side input, so the pull request's other facts still stand, and the approve step, which reads the same rule, is where such a failure shows. */
async function baseWantsThreadsResolved(
  ruleOf: RuleOf,
  baseBranch: string | undefined,
): Promise<boolean> {
  if (!baseBranch) {
    return false;
  }
  const rule = await ruleOf(baseBranch).catch((error: unknown) => {
    console.warn(`[auto-merge] rule of ${baseBranch} not read`, error);

    return null;
  });

  return rule?.requiresConversationResolution === true;
}
