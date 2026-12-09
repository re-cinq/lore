import { ingestWorkflowStatus } from "./ingest-workflow";
import { reposNeedingWorkflowFix, type WorkflowFixRepo } from "./workflow-fix";

/** What deciding the offer reads, each asked only when the answer before it leaves the offer open. */
export interface WorkflowUpdateOfferPorts {
  /** The installed `lore-ingest.yml` on the default branch; null when there is none. */
  ingestWorkflow(): Promise<string | null>;
  /** Whether GitHub gives the signed-in person `write` on the repository today. */
  hasWrite(): Promise<boolean>;
}

/** Whether the overview offers **Update workflows** (#4340): the repository's onboarding pull request has merged, its ingest workflow is missing or stale (the rule that offers Update setup), and the person has `write`. A read that fails is no offer. */
export async function workflowUpdateOffered(
  repo: WorkflowFixRepo | null,
  ports: WorkflowUpdateOfferPorts,
): Promise<boolean> {
  if (!repo?.onboarding_pr_merged) {
    return false;
  }

  try {
    const status = ingestWorkflowStatus(await ports.ingestWorkflow());
    const flagged = reposNeedingWorkflowFix(
      [repo],
      new Map([[repo.full_name, status]]),
    );

    return flagged.length > 0 && (await ports.hasWrite());
  } catch {
    return false;
  }
}
