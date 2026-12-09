// A person asked for one repository's Lore workflow pull request now (#4340): lore-api has checked the repository and recorded who asked, and this runs the sweep's workflow update case for that repository alone, as the App, outside any pass.
import { errorMessage } from "@re-cinq/lore-shared";
import type { EventHandler } from "@re-cinq/lore-shared/project/events/drain-loop.js";
import {
  runWorkflowStep,
  type WorkflowStepFailure,
  type WorkflowStepPass,
  type WorkflowStepState,
} from "../work/reconcile-repos/workflow-step.js";

const WORKFLOW_UPDATE_REQUESTED = "repo.workflow_update.requested";

export const WORKFLOW_UPDATE_EVENTS: readonly string[] = [
  WORKFLOW_UPDATE_REQUESTED,
];

export interface WorkflowUpdateHandlerDeps {
  /** The workflow update case for one repository. It takes the repository's lock and gives way to an onboarding in flight. A failure it has recorded in `lore.repos.last_error` it answers as `failed`; one it has not recorded it throws. */
  update(
    repo: string,
    pass: WorkflowStepPass,
  ): Promise<{ state: WorkflowStepState } | WorkflowStepFailure>;
  log?(line: string): void;
}

const OUTCOME: Record<WorkflowStepState, string> = {
  settled: "ran",
  waiting:
    "left alone, an onboarding or re-onboarding is in flight or a pull request is open on the workflow branch",
  locked: "left to the run that holds the repository's lock",
};

export const workflowUpdateProductionDeps: WorkflowUpdateHandlerDeps = {
  update: runWorkflowStep,
};

export function workflowUpdateHandlers(
  deps: WorkflowUpdateHandlerDeps = workflowUpdateProductionDeps,
): Map<string, EventHandler> {
  return new Map<string, EventHandler>([
    [WORKFLOW_UPDATE_REQUESTED, onRequested(deps)],
  ]);
}

/** One request, one run: the write counts towards no pass's limit (no `claimWrite`), and the repository moves switch is the one lore-api read, since this service holds no copy of it. A failure the step answers as `failed` is on the repository's row, so it is logged here and acknowledged; the hourly sweep tries the repository again. A failure the step throws is on no row (the lock, its first reads, the record itself), so it is thrown on and the bus delivers the event again. */
function onRequested(deps: WorkflowUpdateHandlerDeps): EventHandler {
  const log =
    deps.log ?? ((line) => console.log(`[stations] workflow-update: ${line}`));

  return async (params) => {
    const { repo } = params;

    if (typeof repo !== "string" || repo === "") {
      return;
    }

    const pass = { movesOn: params.moves_on === true };

    log(`${repo}: ${await outcomeOf(deps, repo, pass)}`);
  };
}

async function outcomeOf(
  deps: WorkflowUpdateHandlerDeps,
  repo: string,
  pass: WorkflowStepPass,
): Promise<string> {
  const outcome = await deps.update(repo, pass);

  return outcome.state === "failed"
    ? `failed, ${errorMessage(outcome.error)}`
    : OUTCOME[outcome.state];
}
