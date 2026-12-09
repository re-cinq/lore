// What the workflow update case commits for one installed workflow (#4340): the file is read from the default branch, and its form follows from that text and the repository's recorded CI mode, never from the `workflow_moved` record, which lags the merge.
import {
  identityWorkflow,
  ingestWorkflowContent,
  ingestWorkflowStatus,
  LORE_INGEST_WORKFLOW_PATH,
  TRACE_IMPACT_WORKFLOW_CONTENT,
  TRACE_IMPACT_WORKFLOW_PATH,
  traceImpactWorkflowStatus,
} from "@re-cinq/lore-shared";
import { readsIngestSecret } from "./tests-workflow.js";

/** What decides a file's form besides its text: the repository's recorded CI mode (null when none is recorded) and the install's switch for the repository moves. */
export interface WorkflowContext {
  mode: string | null;
  movesOn: boolean;
}

/** The context `reconcile-repos` moved workflows in before the update case: an identity repository with the moves on. */
export const MOVING: WorkflowContext = { mode: "identity", movesOn: true };

/** True where a workflow that reads the ingest secret is moved onto identity tokens: the moves are on and the repository's recorded mode is `identity`. Everywhere else nothing is moved. */
export function moving(context: WorkflowContext): boolean {
  return context.movesOn && context.mode === "identity";
}

/** One file of the pull request. `content` is given the default branch the pull request is cut from, which the ingest workflow names in its push trigger. A path can be both updated and moved. */
export interface WorkflowChange {
  path: string;
  content: (base: string) => string;
  /** The default branch has no such file. */
  added: boolean;
  /** The file's version marker is older than the template's, or absent. */
  updated: boolean;
  /** The file reads the ingest secret and is replaced by its identity form. */
  moved: boolean;
}

/** lore-ingest.yml: a file already in the identity form keeps it; on the move, one that reads the secret or is missing gets it too; every other file gets the two-mode template, and only when it is missing or stale. */
export function ingestChange(
  text: string | null,
  context: WorkflowContext,
): WorkflowChange | null {
  const reads = text !== null && readsIngestSecret(text);
  const identity = moving(context) || inIdentityForm(text);
  const labels = changed({
    status: ingestWorkflowStatus(text),
    moved: moving(context) && reads,
  });

  return (
    labels && {
      ...labels,
      path: LORE_INGEST_WORKFLOW_PATH,
      content: identity ? identityIngest : ingestWorkflowContent,
    }
  );
}

/** A file that reads no ingest secret is in the identity form already, and is never put back on the two-mode template (FR-450, FR-513). */
function inIdentityForm(text: string | null): boolean {
  return text !== null && !readsIngestSecret(text);
}

function identityIngest(base: string): string {
  return identityWorkflow(ingestWorkflowContent(base));
}

/** The spec-impact workflow, asked only on the move: its template always trades an identity token, so a repository off the move keeps the file it has. */
export function traceImpactChange(text: string | null): WorkflowChange | null {
  const reads = text !== null && readsIngestSecret(text);
  const labels = changed({
    status: traceImpactWorkflowStatus(text),
    moved: reads,
  });

  return (
    labels && {
      ...labels,
      path: TRACE_IMPACT_WORKFLOW_PATH,
      content: () => identityWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT),
    }
  );
}

type Labels = Pick<WorkflowChange, "added" | "updated" | "moved">;

/** What the pull request says of a file, or null for one that is current and has nothing to move. */
function changed(file: {
  status: "missing" | "stale" | "aligned";
  moved: boolean;
}): Labels | null {
  const { status, moved } = file;

  return status === "aligned" && !moved
    ? null
    : { added: status === "missing", updated: status === "stale", moved };
}
