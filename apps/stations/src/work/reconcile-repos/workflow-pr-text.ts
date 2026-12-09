// What the sweep's workflow pull request says (#4340): each path as added, updated or moved onto identity tokens, and the identity-token title and text only when a path is moved.
import type { WorkflowChange } from "./workflow-plan.js";
import { LORE_TESTS_WORKFLOW_PATH } from "./tests-workflow.js";

const MOVE_TITLE = "Move Lore workflows onto GitHub identity tokens";
const UPDATE_TITLE = "Update Lore workflows";

const MOVE_WHY =
  "This Lore install authenticates a repository's CI with GitHub identity tokens. These workflows still read the `LORE_INGEST_TOKEN` secret, which stops working once the install's shared token is withdrawn.";
const UPDATE_WHY =
  "This repository's Lore workflows are missing or older than the ones this Lore release installs.";
const MOVE_WHAT =
  "A moved workflow asks GitHub for an identity token (`id-token: write`, `LORE_CI_AUTH: identity`) and no longer reads `LORE_INGEST_TOKEN`. Nothing else in it changes.";
const UPDATE_WHAT =
  "An added or updated workflow is the current template of this Lore release. How it authenticates is not changed by the update.";
const TESTING =
  "After the merge, the next run of each workflow on the default branch must be green and must reach Lore.";
const TESTS_TESTING =
  "For `lore-tests.yml`, read the report step's log: a report Lore refused shows there as a warning while the run stays green.";

const moved = (file: WorkflowChange): boolean => file.moved;
const refreshed = (file: WorkflowChange): boolean => file.added || file.updated;

export function pullTitle(files: WorkflowChange[]): string {
  return files.some(moved) ? MOVE_TITLE : UPDATE_TITLE;
}

/** The commit that carries one file. */
export function commitMessage(file: WorkflowChange): string {
  if (file.moved) {
    return `chore(lore): identity-token ${file.path}`;
  }

  return `chore(lore): ${file.added ? "add" : "update"} ${file.path}`;
}

/** The body carries the three sections the description check Lore's onboarding installs asks for, so Lore's own pull request passes it. */
export function pullBody(files: WorkflowChange[]): string {
  return [
    "## Why",
    "",
    said(files, MOVE_WHY, UPDATE_WHY),
    "",
    "## What Changed",
    "",
    ...files.map((file) => `- \`${file.path}\`: ${labelOf(file)}`),
    "",
    said(files, MOVE_WHAT, UPDATE_WHAT),
    "",
    "## Testing",
    "",
    testing(files),
  ].join("\n");
}

/** The sentences that apply: the identity-token one only when a path is moved, the update one only when a path is added or updated. */
function said(files: WorkflowChange[], move: string, update: string): string {
  return [
    ...(files.some(moved) ? [move] : []),
    ...(files.some(refreshed) ? [update] : []),
  ].join(" ");
}

function labelOf(file: WorkflowChange): string {
  return [
    ...(file.added ? ["added"] : []),
    ...(file.updated ? ["updated"] : []),
    ...(file.moved ? ["moved onto identity tokens"] : []),
  ].join(" and ");
}

function testing(files: WorkflowChange[]): string {
  return files.some((file) => file.path === LORE_TESTS_WORKFLOW_PATH)
    ? `${TESTING} ${TESTS_TESTING}`
    : TESTING;
}
