// The one pull request the sweep keeps on a repository for Lore's workflows: it moves an installed workflow onto identity tokens (specs/machine-callers-own-credentials FR-245, FR-246, FR-281, FR-282, FR-289) and replaces one that is missing or stale with the current template (#4340).
import type { CreateBranchOptions } from "@re-cinq/lore-shared/project/lib/github-port.js";
import {
  ensurePull,
  type PullOpener,
} from "@re-cinq/lore-shared/project/pulls/ensure-pull.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import type { BranchRepo } from "@re-cinq/lore-shared/project/repo/ensure-branch.js";
import {
  identityWorkflow,
  LORE_INGEST_WORKFLOW_PATH,
  TRACE_IMPACT_WORKFLOW_PATH,
} from "@re-cinq/lore-shared";
import {
  LORE_TESTS_WORKFLOW_PATH,
  MANUAL_EDIT,
  moveTestsWorkflow,
  type TestsWorkflowMove,
} from "./tests-workflow.js";
import {
  ingestChange,
  MOVING,
  moving,
  traceImpactChange,
  type WorkflowChange,
  type WorkflowContext,
} from "./workflow-plan.js";
import {
  enforceOwnBranch,
  newest,
  refusedCut,
  WORKFLOW_PR_BRANCH,
  type BranchPulls,
  abandoned,
  unsureCut,
} from "./workflow-branch-proof.js";
import { commitMessage, pullBody, pullTitle } from "./workflow-pr-text.js";

export { WORKFLOW_PR_BRANCH };

export interface WorkflowPrDeps {
  repo: BranchRepo & {
    /** The file at `ref`, null only when the repository has none there: a read GitHub refused or failed throws, so an outage is never planned from as a missing workflow. */
    readStrict(path: string, ref: string): Promise<string | null>;
    headSha(branch: string): Promise<string>;
    deleteBranch(branch: string): Promise<void>;
    commitFile(
      branch: string,
      path: string,
      content: string,
      message: string,
    ): Promise<void>;
  };
  pulls: PullOpener;
}

export { identityWorkflow };

/** Commits what the installed workflows of an identity repository need to one branch and opens its pull request. */
export async function openWorkflowPr(deps: WorkflowPrDeps): Promise<PullRef> {
  const at = await revision(deps);
  const { files } = await held(deps, MOVING, at.sha);

  return commitAndOpen(deps, files, at);
}

/** The branch is cut from the default branch each time: no pull request is open on it here, and one an earlier pull request left behind would carry that pull request's commits. `cut` says what happens to a branch that exists: replaced (FR-551) unless the caller asks to keep it. */
async function commitAndOpen(
  deps: WorkflowPrDeps,
  files: WorkflowChange[],
  at: Revision,
  cut: CreateBranchOptions = {},
): Promise<PullRef> {
  const { base, sha: baseSha } = at;
  const { repo } = deps;

  await repo
    .createBranch(WORKFLOW_PR_BRANCH, base, { ...cut, baseSha })
    .catch((error: unknown) => unsureCut(repo, error, baseSha));

  return filled(deps, files, base).catch((error: unknown) =>
    abandoned(deps.repo, error),
  );
}

/** The commits and the pull request on the branch this run just cut. */
async function filled(
  deps: WorkflowPrDeps,
  files: WorkflowChange[],
  base: string,
): Promise<PullRef> {
  for (const file of files) {
    await committed(deps, file, base);
  }

  return ensurePull(deps.pulls, WORKFLOW_PR_BRANCH, {
    title: pullTitle(files),
    body: pullBody(files),
    base,
    labels: [],
  });
}

function committed(
  deps: WorkflowPrDeps,
  file: WorkflowChange,
  base: string,
): Promise<void> {
  const { repo } = deps;
  const text = file.content(base);

  return repo.commitFile(
    WORKFLOW_PR_BRANCH,
    file.path,
    text,
    commitMessage(file),
  );
}

/** The one state of the repository a run decides from and writes against: its default branch and the commit that branch ended at when the run began. Every workflow is read at that commit and the branch is cut from it, so a push to the default branch during the run cannot put a plan made from older files on top of newer ones: the pull request then shows its difference against the new head, and GitHub reports a conflict where both changed a file. */
interface Revision {
  base: string;
  sha: string;
}

async function revision(deps: WorkflowPrDeps): Promise<Revision> {
  const base = await deps.repo.defaultBranch();

  return { base, sha: await deps.repo.headSha(base) };
}

/** What the default branch holds that the pull request has to change, and what lore-tests.yml needs. */
interface Held {
  files: WorkflowChange[];
  tests: TestsWorkflowMove;
}

const TESTS_MOVED: TestsWorkflowMove = { kind: "moved" };

/** One read of each workflow the context covers (FR-249f): lore-ingest.yml everywhere; the spec-impact workflow and lore-tests.yml only on the move, because off it neither is touched. */
async function held(
  deps: WorkflowPrDeps,
  context: WorkflowContext,
  ref: string,
): Promise<Held> {
  const ingest = ingestChange(
    await deps.repo.readStrict(LORE_INGEST_WORKFLOW_PATH, ref),
    context,
  );

  if (!moving(context)) {
    return { files: present([ingest]), tests: TESTS_MOVED };
  }
  const trace = traceImpactChange(
    await deps.repo.readStrict(TRACE_IMPACT_WORKFLOW_PATH, ref),
  );
  const tests = await testsMove(deps, ref);

  return { files: [...present([ingest, trace]), ...rewritten(tests)], tests };
}

function present(changes: (WorkflowChange | null)[]): WorkflowChange[] {
  return changes.filter((change) => change !== null);
}

/** What lore-tests.yml on the default branch needs; a repository without the file needs nothing. */
async function testsMove(
  deps: WorkflowPrDeps,
  ref: string,
): Promise<TestsWorkflowMove> {
  const text = await deps.repo.readStrict(LORE_TESTS_WORKFLOW_PATH, ref);

  return text === null ? TESTS_MOVED : moveTestsWorkflow(text);
}

/** lore-tests.yml joins the pull request only when its authentication has to move, never for being old (FR-249a to FR-249c). */
function rewritten(move: TestsWorkflowMove): WorkflowChange[] {
  return move.kind === "rewrite"
    ? [
        {
          path: LORE_TESTS_WORKFLOW_PATH,
          content: () => move.content,
          added: false,
          updated: false,
          moved: true,
        },
      ]
    : [];
}

export interface WorkflowSettleDeps extends WorkflowPrDeps {
  pulls: PullOpener & {
    listByHead(branch: string): Promise<PullRef[]>;
    close(number: number): Promise<void>;
  };
  /** The repository's recorded CI mode and the install's switch. Absent: an identity repository with the moves on. */
  context?: WorkflowContext;
  /** Lore's own login on this install: its App's, or the login of the token it runs on. Absent, or answering undefined (GitHub did not say who the token is), no pull request on the branch is taken for Lore's, and neither is one that names no author: what cannot be proven Lore's is somebody else's. */
  appLogin?: () => Promise<string | undefined>;
  /** Asked once before the first write to the repository (branch, commits, pull request); false leaves the write to a later pass. Absent: every write is allowed. */
  claimWrite?: () => boolean;
  /** Asked immediately before the step's first write to GitHub (the close of its own pull request, or the branch); true leaves everything unwritten, because an onboarding or re-onboarding started since the step first looked. It is asked before `claimWrite`, so a repository that gives way costs the pass no write. Absent: nothing started. */
  giveWay?: () => Promise<boolean>;
  /** Runs when the step waits for a pull request it cannot tell to be Lore's: one is open on the branch and Lore's own login is unknown (GitHub did not say who its token is). Nothing is written, closed or failed. */
  onWait?: () => void;
  /** Runs once the default branch is known to need a change, before GitHub is asked anything else. */
  onChange?: () => void;
  /** The URL of the pull request the repository's last onboarding or re-onboarding opened. While that one is open, nothing is opened here: the sweep gives way to Update setup. */
  onboardingPull?: string | null;
}

const NOTHING = (): Promise<void> => Promise.resolve();

/** True while none of the Lore workflows the repository has reads the LORE_INGEST_TOKEN secret on its default branch where that has to move (FR-249, FR-249f); off the move nothing has to, and the answer is true. The default branch decides, not the history of pull requests: an earlier one that merged settles nothing, because a re-onboarding by an older release, or a revert, puts the old form back. Once a workflow is known to read the secret, `onStale` runs, so a caller whose row is recorded as moved takes the record back for that reason alone and not for a read that failed (FR-249e). One pull request is opened with every file that is missing, stale or to be moved, unless one is open on the branch; Lore's own open pull request is closed once the default branch needs nothing. */
export async function settleWorkflowPr(
  deps: WorkflowSettleDeps,
  onStale: () => Promise<void> = NOTHING,
): Promise<boolean> {
  const at = await revision(deps);
  const found = await held(deps, deps.context ?? MOVING, at.sha);
  const moved = !needsMove(found);

  if (!moved) {
    await onStale();
  }
  await (isCurrent(found) ? closeOwn(deps) : written(deps, found, at));

  return moved;
}

/** A workflow on the default branch reads the secret where that has to move, or lore-tests.yml needs a person. */
function needsMove(found: Held): boolean {
  return found.tests.kind !== "moved" || found.files.some((file) => file.moved);
}

/** Nothing is missing, stale or to be moved. */
function isCurrent(found: Held): boolean {
  return found.files.length === 0 && found.tests.kind === "moved";
}

/** The default branch holds every file in its current form, so a pull request of Lore's still open on the branch has nothing left to bring: a re-onboarding's pull request merged first. */
async function closeOwn(deps: WorkflowSettleDeps): Promise<void> {
  const { open } = await branchPulls(deps);

  if (open && !(await deps.giveWay?.())) {
    await deps.pulls.close(open.number);
  }
}

/** Opens the pull request for the files, when there are any and none is open on the default branch. An unrecognised lore-tests.yml fails here, after the other files got their pull request, and not while one is open. */
async function written(
  deps: WorkflowSettleDeps,
  held: Held,
  at: Revision,
): Promise<void> {
  deps.onChange?.();
  const pulls = await branchPulls(deps);

  if (waitsForOpen(deps, pulls, at.base)) {
    return;
  }

  if (held.files.length > 0) {
    await replaced(deps, pulls, { files: held.files, at });
  }
  enforceRecognised(held.tests);
}

/** While a pull request is open on the branch a run opens no other and changes nothing: Lore's own on the default branch, and, where Lore's login is unknown, any open one, because it may be Lore's. That one is never closed or replaced, whatever its base, and waiting for it is no failure of the repository. */
function waitsForOpen(
  deps: WorkflowSettleDeps,
  pulls: BranchPulls,
  base: string,
): boolean {
  if (pulls.openUnproven) {
    deps.onWait?.();

    return true;
  }

  return pulls.open !== undefined && !stranded(pulls.open, base);
}

async function branchPulls(deps: WorkflowSettleDeps): Promise<BranchPulls> {
  const login = await deps.appLogin?.();
  const onBranch = await deps.pulls.listByHead(WORKFLOW_PR_BRANCH);
  const mine = onBranch.filter((pr) => isOwn(pr, login));

  return {
    mine,
    open: mine.find((pr) => pr.state === "open"),
    loginKnown: login !== undefined,
    foreignOpen: onBranch.filter(
      (pr) => pr.state === "open" && !isOwn(pr, login),
    ),
    openUnproven:
      login === undefined && onBranch.some((pr) => pr.state === "open"),
  };
}

/** A pull request is Lore's only when its author is Lore's own login. With no login to compare (GitHub did not say who Lore's token is), and for a pull request that names no author, it is not: the branch name alone proves nothing, and a pull request taken for Lore's can be closed and its branch deleted. */
function isOwn(pr: PullRef, login: string | undefined): boolean {
  return login !== undefined && pr.author === login;
}

/** A pull request whose base is no longer the repository's default branch: the default branch was renamed. A pull request that names no base is taken to be on it. */
function stranded(pr: PullRef, base: string): boolean {
  return pr.baseBranch !== undefined && pr.baseBranch !== base;
}

/** Cuts the branch and opens the pull request, closing first the one left on a renamed base. The branch is checked before the write is claimed: a branch that is not Lore's is the repository's failure, not a write. */
async function replaced(
  deps: WorkflowSettleDeps,
  pulls: BranchPulls,
  change: { files: WorkflowChange[]; at: Revision },
): Promise<void> {
  if (await onboardingOpen(deps)) {
    return;
  }
  await enforceOwnBranch(deps.repo, pulls);

  if (!(await writeAllowed(deps))) {
    return;
  }

  if (pulls.open) {
    await deps.pulls.close(pulls.open.number);
  }
  await cutAndOpen(deps, pulls, change);
}

/** The last two questions before the first write: whether an onboarding started since the step first looked, and then whether the pass has a write left. */
async function writeAllowed(deps: WorkflowSettleDeps): Promise<boolean> {
  if (await deps.giveWay?.()) {
    return false;
  }

  return deps.claimWrite?.() ?? true;
}

/** Only a branch proven Lore's is deleted and cut again, and only while it still ends where Lore's newest pull request left it: an earlier pull request of Lore's does not make a branch Lore's for good, since somebody can have pushed to it or recreated it since. One that was seen not to exist is created without deleting. A create GitHub refuses, because somebody made the branch since the check or because its head moved, is that repository's failure, and nothing is deleted. */
async function cutAndOpen(
  deps: WorkflowSettleDeps,
  pulls: BranchPulls,
  change: { files: WorkflowChange[]; at: Revision },
): Promise<void> {
  const proof = newest(pulls.mine);
  const cut = proof ? { onlyIfHead: proof.headSha } : { keepExisting: true };

  await commitAndOpen(deps, change.files, change.at, cut).catch(
    (error: unknown) => {
      throw refusedCut(error, pulls, proof);
    },
  );
}

/** True while the pull request of the repository's onboarding or re-onboarding is open: it carries these files too, and its merge is read on a later pass. */
async function onboardingOpen(deps: WorkflowSettleDeps): Promise<boolean> {
  const url = deps.onboardingPull;

  return url ? (await deps.pulls.list()).some((pr) => pr.url === url) : false;
}

/** A lore-tests.yml the rewrite does not recognise is left as it is and fails the step, so the repository is not counted as moved and its `last_error` says what a person has to edit. */
function enforceRecognised(move: TestsWorkflowMove): void {
  if (move.kind === "manual") {
    throw new Error(
      `${LORE_TESTS_WORKFLOW_PATH} needs a manual edit: ${move.reason}. ${MANUAL_EDIT}`,
    );
  }
}
