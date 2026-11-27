// The pull request that moves an installed workflow onto identity tokens (specs/machine-callers-own-credentials FR-245, FR-246, FR-281, FR-282, FR-289).
import {
  ensurePull,
  type PullOpener,
} from "@re-cinq/lore-shared/project/pulls/ensure-pull.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import {
  ensureBranch,
  type BranchRepo,
} from "@re-cinq/lore-shared/project/repo/ensure-branch.js";
import {
  LORE_INGEST_WORKFLOW_CONTENT,
  LORE_INGEST_WORKFLOW_PATH,
  TRACE_IMPACT_WORKFLOW_CONTENT,
  TRACE_IMPACT_WORKFLOW_PATH,
} from "@re-cinq/lore-shared";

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

const TOKEN_ENV =
  /^ *LORE_INGEST_TOKEN: \$\{\{ secrets\.LORE_INGEST_TOKEN \}\}\n/gm;
// The unset-token refusal of the ingest step: an `elif` arm of the identity branch.
const TOKEN_ELIF =
  / *# Same class of misconfiguration: an unset token means every POST is\n[^\n]*\n *elif \[ -z "\$\{LORE_INGEST_TOKEN\}" \]; then\n[^\n]*\n[^\n]*\n/;
// The graph job's refusal, a block that only applies off identity.
const TOKEN_GUARD =
  / *# Same class of misconfiguration: an unset token means every POST is\n[^\n]*\n[^\n]*\n *if \[ "\$\{LORE_CI_AUTH\}" != "identity" \][^\n]*\n[^\n]*\n[^\n]*\n *fi\n/;

/** The canonical workflow with the shared-token path cut out: the run always trades GitHub's identity token, and no line names `LORE_INGEST_TOKEN`. */
export function identityWorkflow(canonical: string): string {
  return canonical
    .replace(TOKEN_ENV, "")
    .replace(TOKEN_GUARD, "")
    .replace(TOKEN_ELIF, "")
    .replace(
      /LORE_CI_AUTH: \$\{\{ vars\.LORE_CI_AUTH \}\}/g,
      "LORE_CI_AUTH: identity",
    )
    .replace(/LORE_INGEST_TOKEN/g, "LORE_IDENTITY_TOKEN");
}

/** Commits the identity-only workflows the repository has installed to one branch and opens its pull request. */
export async function openWorkflowPr(deps: WorkflowPrDeps): Promise<PullRef> {
  return commitAndOpen(deps, await changes(deps));
}

type WorkflowChange = { path: string; content: string };

async function commitAndOpen(
  deps: WorkflowPrDeps,
  files: WorkflowChange[],
): Promise<PullRef> {
  await ensureBranch(deps.repo, WORKFLOW_PR_BRANCH);

  for (const file of files) {
    await deps.repo.commitFile(
      WORKFLOW_PR_BRANCH,
      file.path,
      file.content,
      `chore(lore): identity-token ${file.path}`,
    );
  }

  return ensurePull(deps.pulls, WORKFLOW_PR_BRANCH, {
    title: "Move Lore workflows onto GitHub identity tokens",
    body: "Lore's workflows ask GitHub for an identity token and no longer read `LORE_INGEST_TOKEN`.",
    labels: [],
  });
}

async function changes(deps: WorkflowPrDeps): Promise<WorkflowChange[]> {
  const wanted = [
    [LORE_INGEST_WORKFLOW_PATH, LORE_INGEST_WORKFLOW_CONTENT],
    [TRACE_IMPACT_WORKFLOW_PATH, TRACE_IMPACT_WORKFLOW_CONTENT],
  ] as const;
  const out: WorkflowChange[] = [];

  for (const [path, canonical] of wanted) {
    if ((await deps.repo.read(path)) !== null) {
      out.push({ path, content: identityWorkflow(canonical) });
    }
  }

  return out;
}

export interface WorkflowSettleDeps extends WorkflowPrDeps {
  pulls: PullOpener & { listByHead(branch: string): Promise<PullRef[]> };
}

/** True once the workflow pull request has merged, or when the repository has no installed workflow to change, in which case no branch and no pull request is opened; otherwise it is opened, or the open one reused untouched, and the answer is false (FR-249). */
export async function settleWorkflowPr(
  deps: WorkflowSettleDeps,
): Promise<boolean> {
  const onBranch = await deps.pulls.listByHead(WORKFLOW_PR_BRANCH);

  if (onBranch.some((pr) => pr.state === "merged")) {
    return true;
  }

  if (onBranch.some((pr) => pr.state === "open")) {
    return false;
  }
  const files = await changes(deps);

  if (files.length === 0) {
    return true;
  }
  await commitAndOpen(deps, files);

  return false;
}
