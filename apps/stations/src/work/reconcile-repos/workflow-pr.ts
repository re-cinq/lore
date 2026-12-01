// The pull request that moves an installed workflow onto identity tokens (specs/machine-callers-own-credentials FR-245, FR-246, FR-281, FR-282, FR-289).
import {
  ensurePull,
  type PullOpener,
} from "@re-cinq/lore-shared/project/pulls/ensure-pull.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import type { BranchRepo } from "@re-cinq/lore-shared/project/repo/ensure-branch.js";
import {
  identityWorkflow,
  LORE_INGEST_WORKFLOW_CONTENT,
  LORE_INGEST_WORKFLOW_PATH,
  TRACE_IMPACT_WORKFLOW_CONTENT,
  TRACE_IMPACT_WORKFLOW_PATH,
} from "@re-cinq/lore-shared";
import {
  LORE_TESTS_WORKFLOW_PATH,
  MANUAL_EDIT,
  moveTestsWorkflow,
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
  return commitAndOpen(deps, await changes(deps));
}

type WorkflowChange = { path: string; content: string };

/** The branch is cut from the default branch each time: no pull request is open on it here, and one an earlier pull request left behind would carry that pull request's commits. */
async function commitAndOpen(
  deps: WorkflowPrDeps,
  files: WorkflowChange[],
): Promise<PullRef> {
  const base = await deps.repo.defaultBranch();

  await deps.repo.createBranch(WORKFLOW_PR_BRANCH, base);

  for (const { path, content } of files) {
    const message = `chore(lore): identity-token ${path}`;

    await deps.repo.commitFile(WORKFLOW_PR_BRANCH, path, content, message);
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

async function changes(deps: WorkflowPrDeps): Promise<WorkflowChange[]> {
  return [...(await templated(deps)), ...rewritten(await testsMove(deps))];
}

/** The two workflows Lore owns whole: each is replaced by its identity-only form where the repository has it in another form. */
async function templated(deps: WorkflowPrDeps): Promise<WorkflowChange[]> {
  const wanted = [
    [LORE_INGEST_WORKFLOW_PATH, LORE_INGEST_WORKFLOW_CONTENT],
    [TRACE_IMPACT_WORKFLOW_PATH, TRACE_IMPACT_WORKFLOW_CONTENT],
  ] as const;
  const out: WorkflowChange[] = [];

  for (const [path, canonical] of wanted) {
    const moved = identityWorkflow(canonical);
    const held = await deps.repo.read(path);

    if (held !== null && held !== moved) {
      out.push({ path, content: moved });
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
    ? [{ path: LORE_TESTS_WORKFLOW_PATH, content: move.content }]
    : [];
}

export interface WorkflowSettleDeps extends WorkflowPrDeps {
  pulls: PullOpener & { listByHead(branch: string): Promise<PullRef[]> };
}

/** True once the workflow pull request has merged and lore-tests.yml on the default branch reads no LORE_INGEST_TOKEN secret, or when the repository has no installed workflow to change, in which case no branch and no pull request is opened; otherwise it is opened, or the open one reused untouched, and the answer is false (FR-249, FR-249b). */
export async function settleWorkflowPr(
  deps: WorkflowSettleDeps,
): Promise<boolean> {
  const onBranch = await deps.pulls.listByHead(WORKFLOW_PR_BRANCH);

  if (onBranch.some((pr) => pr.state === "open")) {
    return false;
  }
  const tests = await testsMove(deps);
  const merged = onBranch.some((pr) => pr.state === "merged");

  const lore = merged ? [] : await templated(deps);

  return opened(deps, tests, [...lore, ...rewritten(tests)]);
}

/** For a row already recorded as moved (FR-249e): one read of lore-tests.yml, and true while it reads no secret. Once the file is known to read it, `onStale` runs, so the caller takes the record back for that reason alone and not for a read that failed; then that file alone gets a pull request, unless one is open on the branch, and the answer is false. */
export async function settleTestsWorkflow(
  deps: WorkflowSettleDeps,
  onStale: () => Promise<void>,
): Promise<boolean> {
  const tests = await testsMove(deps);

  if (tests.kind === "moved") {
    return true;
  }
  await onStale();
  const onBranch = await deps.pulls.listByHead(WORKFLOW_PR_BRANCH);

  if (onBranch.some((pr) => pr.state === "open")) {
    return false;
  }

  return opened(deps, tests, rewritten(tests));
}

/** Opens the pull request for the files, when there are any, and answers whether nothing was left to change. */
async function opened(
  deps: WorkflowPrDeps,
  tests: TestsWorkflowMove,
  files: WorkflowChange[],
): Promise<boolean> {
  if (files.length > 0) {
    await commitAndOpen(deps, files);
  }
  enforceRecognised(tests);

  return files.length === 0;
}

/** A lore-tests.yml the rewrite does not recognise is left as it is and fails the step, so the repository is not counted as moved and its `last_error` says what a person has to edit. */
function enforceRecognised(move: TestsWorkflowMove): void {
  if (move.kind === "manual") {
    throw new Error(
      `${LORE_TESTS_WORKFLOW_PATH} needs a manual edit: ${move.reason}. ${MANUAL_EDIT}`,
    );
  }
}
