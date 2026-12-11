// The verbatim half of onboarding: the canonical workflows and the static templates, committed by Lore before the onboard line's agent runs — an LLM retyping YAML it was handed is how a workflow drifts from its canonical version.

import { CODEOWNERS_PATHS } from "../../domain/codeowners.js";
import { withPackOwners } from "../../domain/pack-codeowners.js";
import { errorMessage, type StepFailure } from "../../lib/error-classify.js";
import {
  ingestWorkflowContent,
  LORE_INGEST_WORKFLOW_PATH,
} from "../ingest-workflow.js";
import { identityWorkflow } from "../identity-workflow.js";
import {
  ONBOARD_STATIC_FILES,
  type OnboardFileOwner,
} from "../onboard-content.js";
import {
  TRACE_IMPACT_WORKFLOW_PATH,
  TRACE_IMPACT_WORKFLOW_CONTENT,
} from "../trace-impact-workflow.js";

/** The slice of `project.repo` the scaffold needs — narrow so tests need no Project. */
export interface ScaffoldRepo {
  read(path: string, ref?: string): Promise<string | null>;
  /** Names the branch the ingest workflow's push trigger is written for. */
  defaultBranch(): Promise<string>;
  commitFile(
    branch: string,
    path: string,
    content: string,
    message: string,
  ): Promise<void>;
}

export interface OnboardScaffoldResult {
  committed: string[];
  failures: StepFailure[];
}

/** Which workflow form onboarding writes: `moved` once moved, `existing` when the CI key could not report it. */
export type WorkflowForm = "two-mode" | "moved" | "existing";

interface ScaffoldFile {
  path: string;
  owner: OnboardFileOwner;
  content: string;
  /** The moved form of a workflow: a repository holding it is already up to date. */
  moved?: string;
}

/** A file whose content names the repository's default branch, so it is written once that is known. */
interface BranchScaffoldFile {
  path: string;
  owner: OnboardFileOwner;
  forDefaultBranch(branch: string): Pick<ScaffoldFile, "content" | "moved">;
}

/** Every deterministic file: the two workflows are Lore's, the static templates carry their own owner. */
const SCAFFOLD_FILES: readonly (ScaffoldFile | BranchScaffoldFile)[] = [
  {
    path: LORE_INGEST_WORKFLOW_PATH,
    owner: "lore",
    forDefaultBranch: (branch) => ({
      content: ingestWorkflowContent(branch),
      moved: identityWorkflow(ingestWorkflowContent(branch)),
    }),
  },
  {
    path: TRACE_IMPACT_WORKFLOW_PATH,
    owner: "lore",
    content: TRACE_IMPACT_WORKFLOW_CONTENT,
    moved: identityWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT),
  },
  ...ONBOARD_STATIC_FILES,
];

/** Brings the branch's deterministic files to today's requirements — the same rule for a first onboarding and a hand-triggered update. A failed file is recorded, never thrown: the agent still owes its half, and the ticket comment reports the gap. */
export async function commitOnboardScaffold(
  repo: ScaffoldRepo,
  branch: string,
  workflowForm: WorkflowForm = "two-mode",
): Promise<OnboardScaffoldResult> {
  const result: OnboardScaffoldResult = { committed: [], failures: [] };

  for (const file of SCAFFOLD_FILES) {
    await tryCommitScaffoldFile({ repo, branch, workflowForm }, file, result);
  }
  await tryCommitPackOwners(repo, branch, result);

  return result;
}

/** The repository's CODEOWNERS is its own file, so Lore only appends: the first file GitHub reads gains the pack entries it lacks, and a repository with no CODEOWNERS gets none. */
async function tryCommitPackOwners(
  repo: ScaffoldRepo,
  branch: string,
  result: OnboardScaffoldResult,
): Promise<void> {
  try {
    const path = await commitPackOwners(repo, branch);

    if (path !== null) {
      result.committed.push(path);
    }
  } catch (err) {
    console.error(`[onboard] failed CODEOWNERS: ${errorMessage(err)}`);
    result.failures.push({ step: "CODEOWNERS", error: errorMessage(err) });
  }
}

/** The path committed, or null when the file needs no entry. */
async function commitPackOwners(
  repo: ScaffoldRepo,
  branch: string,
): Promise<string | null> {
  const texts = await Promise.all(
    CODEOWNERS_PATHS.map((path) => repo.read(path, branch)),
  );
  const at = texts.findIndex((text) => text !== null);
  const content = withPackOwners(texts[at] ?? "");

  if (content === null) {
    return null;
  }
  await repo.commitFile(
    branch,
    CODEOWNERS_PATHS[at],
    content,
    `lore: update ${CODEOWNERS_PATHS[at]}`,
  );

  return CODEOWNERS_PATHS[at];
}

interface ScaffoldTarget {
  repo: ScaffoldRepo;
  branch: string;
  workflowForm: WorkflowForm;
}

async function tryCommitScaffoldFile(
  target: ScaffoldTarget,
  file: ScaffoldFile | BranchScaffoldFile,
  result: OnboardScaffoldResult,
): Promise<void> {
  try {
    if (await commitScaffoldFile(target, file)) {
      result.committed.push(file.path);
    }
  } catch (err) {
    console.error(`[onboard] failed ${file.path}: ${errorMessage(err)}`);
    result.failures.push({ step: file.path, error: errorMessage(err) });
  }
}

async function commitScaffoldFile(
  target: ScaffoldTarget,
  entry: ScaffoldFile | BranchScaffoldFile,
): Promise<boolean> {
  const file = await withContent(target, entry);
  const current = await target.repo.read(file.path, target.branch);
  const content = desiredContent(file, target.workflowForm, current);

  if (content === null) {
    return false;
  }
  await target.repo.commitFile(
    target.branch,
    file.path,
    content,
    `lore: update ${file.path}`,
  );

  return true;
}

/** The default branch is read here, per file that needs it, so a read that fails is that file's failure and the others are still committed. */
async function withContent(
  target: ScaffoldTarget,
  file: ScaffoldFile | BranchScaffoldFile,
): Promise<ScaffoldFile> {
  return "forDefaultBranch" in file
    ? {
        path: file.path,
        owner: file.owner,
        ...file.forDefaultBranch(await target.repo.defaultBranch()),
      }
    : file;
}

const WORKFLOW_CONTENT: Record<
  WorkflowForm,
  (file: ScaffoldFile, current: string | null) => string | null
> = {
  "two-mode": (file) => file.content,
  moved: (file) => file.moved ?? file.content,
  // Without the CI key's answer an installed workflow stays as it is rather than risk moving it back.
  existing: (file, current) => (current === null ? file.content : null),
};

function desiredContent(
  file: ScaffoldFile,
  workflowForm: WorkflowForm,
  current: string | null,
): string | null {
  const content = file.moved
    ? WORKFLOW_CONTENT[workflowForm](file, current)
    : file.content;

  if (
    content === null ||
    !decideScaffoldCommit({ ...file, content }, current)
  ) {
    return null;
  }

  return content;
}

/** Whether a file is committed, given what the branch holds at its path. A Lore-owned file is committed whenever it differs from the canonical content — that IS the update; a repo-owned one only when absent. An identical file is never committed: GitHub's contents API makes a commit even for identical bytes, and an up-to-date repo would get an empty pull request. */
export function decideScaffoldCommit(
  file: Pick<ScaffoldFile, "owner" | "content" | "moved">,
  current: string | null,
): boolean {
  if (file.owner === "lore") {
    return current !== file.content && current !== file.moved;
  }

  return current === null;
}
