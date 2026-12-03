// The pull request that moves an installed workflow onto identity tokens (specs/machine-callers-own-credentials FR-245, FR-246, FR-281, FR-282, FR-289).
import {
  ensurePull,
  type PullOpener,
} from "@re-cinq/lore-shared/project/pulls/ensure-pull.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import type { BranchRepo } from "@re-cinq/lore-shared/project/repo/ensure-branch.js";
import {
  identityWorkflow,
  ingestWorkflowContent,
  LORE_INGEST_WORKFLOW_PATH,
  TRACE_IMPACT_WORKFLOW_CONTENT,
  TRACE_IMPACT_WORKFLOW_PATH,
} from "@re-cinq/lore-shared";
import {
  LORE_TESTS_WORKFLOW_PATH,
  MANUAL_EDIT,
  moveTestsWorkflow,
  readsIngestSecret,
  type TestsWorkflowMove,
} from "./tests-workflow.js";

export const WORKFLOW_PR_BRANCH = "lore/identity-token-workflow";

export interface WorkflowPrDeps {
  repo: BranchRepo & {
    read(path: string): Promise<string | null>;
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

/** Commits the identity-only workflows the repository has installed to one branch and opens its pull request. */
export async function openWorkflowPr(deps: WorkflowPrDeps): Promise<PullRef> {
  return commitAndOpen(deps, (await held(deps)).files);
}

/** `content` is given the default branch the pull request is cut from, which the ingest workflow names in its push trigger. */
type WorkflowChange = { path: string; content: (base: string) => string };

/** The branch is cut from the default branch each time: no pull request is open on it here, and one an earlier pull request left behind would carry that pull request's commits. */
async function commitAndOpen(
  deps: WorkflowPrDeps,
  files: WorkflowChange[],
): Promise<PullRef> {
  const base = await deps.repo.defaultBranch();

  await deps.repo.createBranch(WORKFLOW_PR_BRANCH, base);

  for (const { path, content } of files) {
    const message = `chore(lore): identity-token ${path}`;
    const text = content(base);

    await deps.repo.commitFile(WORKFLOW_PR_BRANCH, path, text, message);
  }

  return ensurePull(deps.pulls, WORKFLOW_PR_BRANCH, {
    title: "Move Lore workflows onto GitHub identity tokens",
    body: pullBody(files),
    base,
    labels: [],
  });
}

/** The body carries the three sections the description check Lore's onboarding installs asks for, so Lore's own pull request passes it. */
function pullBody(files: WorkflowChange[]): string {
  return [
    "## Why",
    "",
    "This Lore install authenticates a repository's CI with GitHub identity tokens. These workflows still read the `LORE_INGEST_TOKEN` secret, which stops working once the install's shared token is withdrawn.",
    "",
    "## What Changed",
    "",
    ...files.map((file) => `- \`${file.path}\``),
    "",
    "Each asks GitHub for an identity token (`id-token: write`, `LORE_CI_AUTH: identity`) and no longer reads `LORE_INGEST_TOKEN`. Nothing else in them changes.",
    "",
    "## Testing",
    "",
    "After the merge, the next run of each workflow on the default branch must be green and must reach Lore. For `lore-tests.yml`, read the report step's log: a report Lore refused shows there as a warning while the run stays green.",
  ].join("\n");
}

/** What the default branch still holds in a form that reads the secret: the Lore workflows to replace, and what lore-tests.yml needs. */
interface Held {
  files: WorkflowChange[];
  tests: TestsWorkflowMove;
}

/** One read of each of the three workflows (FR-249f). */
async function held(deps: WorkflowPrDeps): Promise<Held> {
  const lore = await templated(deps);
  const tests = await testsMove(deps);

  return { files: [...lore, ...rewritten(tests)], tests };
}

/** The two workflows Lore owns whole: each is replaced by its identity-only form where the repository has it and it reads the secret. One that reads no secret is left as it is, whatever form it has. */
async function templated(deps: WorkflowPrDeps): Promise<WorkflowChange[]> {
  const wanted = [
    [LORE_INGEST_WORKFLOW_PATH, ingestWorkflowContent],
    [TRACE_IMPACT_WORKFLOW_PATH, () => TRACE_IMPACT_WORKFLOW_CONTENT],
  ] as const;
  const out: WorkflowChange[] = [];

  for (const [path, canonical] of wanted) {
    const text = await deps.repo.read(path);

    if (text !== null && readsIngestSecret(text)) {
      out.push({
        path,
        content: (base) => identityWorkflow(canonical(base)),
      });
    }
  }

  return out;
}

/** What lore-tests.yml on the default branch needs; a repository without the file needs nothing. */
async function testsMove(deps: WorkflowPrDeps): Promise<TestsWorkflowMove> {
  const text = await deps.repo.read(LORE_TESTS_WORKFLOW_PATH);

  return text === null ? { kind: "moved" } : moveTestsWorkflow(text);
}

function rewritten(move: TestsWorkflowMove): WorkflowChange[] {
  return move.kind === "rewrite"
    ? [{ path: LORE_TESTS_WORKFLOW_PATH, content: () => move.content }]
    : [];
}

export interface WorkflowSettleDeps extends WorkflowPrDeps {
  pulls: PullOpener & { listByHead(branch: string): Promise<PullRef[]> };
}

const NOTHING = (): Promise<void> => Promise.resolve();

/** True while none of the Lore workflows the repository has reads the LORE_INGEST_TOKEN secret on its default branch (FR-249, FR-249f). The default branch decides, not the history of pull requests: an earlier one that merged settles nothing, because a re-onboarding by an older release, or a revert, puts the old form back. Once a workflow is known to read the secret, `onStale` runs, so a caller whose row is recorded as moved takes the record back for that reason alone and not for a read that failed (FR-249e). Then one pull request is opened with every file that needs it, unless one is open on the branch, and the answer is false. */
export async function settleWorkflowPr(
  deps: WorkflowSettleDeps,
  onStale: () => Promise<void> = NOTHING,
): Promise<boolean> {
  const { files, tests } = await held(deps);

  if (files.length === 0 && tests.kind === "moved") {
    return true;
  }
  await onStale();
  const onBranch = await deps.pulls.listByHead(WORKFLOW_PR_BRANCH);

  if (onBranch.some((pr) => pr.state === "open")) {
    return false;
  }

  return opened(deps, tests, files);
}

/** Opens the pull request for the files, when there are any, and answers false: the workflows are moved only once the default branch holds them. An unrecognised lore-tests.yml fails here, after the other files got their pull request. */
async function opened(
  deps: WorkflowPrDeps,
  tests: TestsWorkflowMove,
  files: WorkflowChange[],
): Promise<boolean> {
  if (files.length > 0) {
    await commitAndOpen(deps, files);
  }
  enforceRecognised(tests);

  return false;
}

/** A lore-tests.yml the rewrite does not recognise is left as it is and fails the step, so the repository is not counted as moved and its `last_error` says what a person has to edit. */
function enforceRecognised(move: TestsWorkflowMove): void {
  if (move.kind === "manual") {
    throw new Error(
      `${LORE_TESTS_WORKFLOW_PATH} needs a manual edit: ${move.reason}. ${MANUAL_EDIT}`,
    );
  }
}
