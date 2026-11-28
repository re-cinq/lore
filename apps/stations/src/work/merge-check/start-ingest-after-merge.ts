import type { Project } from "@re-cinq/lore-shared";
import type { PendingOnboardingRepo } from "@re-cinq/lore-shared/project/settings/settings-port.js";
import {
  startFirstIngest,
  type FirstIngestWorkflows,
} from "@re-cinq/lore-shared/onboard/start-first-ingest.js";
import { validateOnboardingAfterIngest } from "../../outbound/validate-after-ingest.js";

type IngestProject = {
  repo: Pick<Project["repo"], "defaultBranch">;
  settings: FirstIngestWorkflows;
};

/** The merged onboarding PR's push run only sends its own diff, so the first full ingestion is started here. Never raised: the repo is already marked merged and the sweep has other repos to check. */
export async function startIngestAfterMerge(
  repo: Pick<PendingOnboardingRepo, "full_name">,
  project: IngestProject,
): Promise<void> {
  try {
    const { started, gaps } = await startFirstIngest(
      project.settings,
      await project.repo.defaultBranch(),
    );

    console.log(
      `[job] merge-check: ${repo.full_name} first ingest started [${started.join(", ")}], gaps [${gaps.map((gap) => `${gap.step}: ${gap.error}`).join("; ")}]`,
    );
    await validateOnboardingAfterIngest(repo.full_name, { started, gaps });
  } catch (err) {
    console.error(
      `[job] merge-check: ${repo.full_name} first ingest not started:`,
      err,
    );
  }
}
