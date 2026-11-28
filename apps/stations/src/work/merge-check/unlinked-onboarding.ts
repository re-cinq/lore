import type { Project } from "@re-cinq/lore-shared";
import type { UnlinkedOnboardingRepo } from "@re-cinq/lore-shared/project/settings/settings-port.js";
import type { FirstIngestWorkflows } from "@re-cinq/lore-shared/onboard/start-first-ingest.js";
import { caughtPerRepo } from "./per-repo.js";
import { startIngestAfterMerge } from "./start-ingest-after-merge.js";

const ONBOARD_BRANCH_PREFIX = "lore/onboard/";
const NOT_RECORDED = false;

export interface UnlinkedOnboardingDeps {
  projectFor(repo: UnlinkedOnboardingRepo): Promise<{
    pulls: Pick<Project["pulls"], "listMergedSince">;
    repo: Pick<Project["repo"], "defaultBranch">;
    settings: FirstIngestWorkflows;
  }>;
  recordOnboardingMerged(id: string, prUrl: string): Promise<void>;
}

/** Repos onboarded with no stored PR URL: the merged `lore/onboard/` pull request is found by its branch and recorded. Each repo is caught on its own, like the sweep above. */
export async function sweepUnlinkedOnboardingRepos(
  repos: UnlinkedOnboardingRepo[],
  deps: UnlinkedOnboardingDeps,
): Promise<number> {
  let recordedCount = 0;

  for (const repo of repos) {
    if (
      await caughtPerRepo(repo.full_name, NOT_RECORDED, () =>
        recordUnlinkedMerge(repo, deps),
      )
    ) {
      recordedCount++;
    }
  }

  return recordedCount;
}

async function recordUnlinkedMerge(
  repo: UnlinkedOnboardingRepo,
  deps: UnlinkedOnboardingDeps,
): Promise<boolean> {
  const project = await deps.projectFor(repo);
  const merged = await project.pulls.listMergedSince(repo.onboarded_at);
  const onboardPull = merged.find((pull) =>
    pull.branch.startsWith(ONBOARD_BRANCH_PREFIX),
  );

  if (!onboardPull) {
    return false;
  }
  await deps.recordOnboardingMerged(repo.id, onboardPull.url);
  console.log(`[job] merge-check: ${repo.full_name} PR merged`);
  await startIngestAfterMerge(repo, project);

  return true;
}
