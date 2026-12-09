// What the overview's workflow status line is read from (#4340): the branch the stations open the workflow pull request from, and the workflow step's own text in `lore.repos.last_error`.

/** The stations' `WORKFLOW_PR_BRANCH` (`apps/stations/src/work/reconcile-repos/workflow-branch-proof.ts`); the test beside this file fails when the two differ. */
export const WORKFLOW_PR_BRANCH = "lore/identity-token-workflow";

const WORKFLOW_PREFIX = "workflow: ";

/** The error the workflow step recorded, without the step's prefix and the `Error: ` its stringified error starts with; null for a row with no error or with another step's, whose text is not this answer's to show. */
export function workflowErrorOf(lastError: string | null): string | null {
  if (!lastError?.startsWith(WORKFLOW_PREFIX)) {
    return null;
  }

  return lastError.slice(WORKFLOW_PREFIX.length).replace(/^Error: /, "");
}
