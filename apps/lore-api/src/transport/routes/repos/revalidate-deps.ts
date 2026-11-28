import type { IngestStart } from "@re-cinq/lore-shared";
import type { Pool } from "pg";
import { startFirstIngest } from "@re-cinq/lore-shared/onboard/index.js";
import { projectFor } from "../../../outbound/project-boot.js";
import {
  saveValidation,
  validateThroughGithub,
} from "../onboarding/onboarding-validate.js";
import type { RevalidateDeps } from "../../../work/repo/revalidate-on-update.js";

export function productionRevalidateDeps(pool: Pool): RevalidateDeps {
  return {
    onboarded: async (repo) => {
      const { rows } = await pool.query<{ onboarding_pr_merged: boolean }>(
        "SELECT onboarding_pr_merged FROM lore.repos WHERE full_name = $1",
        [repo],
      );

      return rows[0]?.onboarding_pr_merged === true;
    },
    startIngest: (repo) => startIngestFor(repo),
    validate: (repo, ingest) => validateThroughGithub(pool, repo, ingest),
    save: (repo, stored) => saveValidation(pool, repo, stored),
    log: (line) => console.log(line),
  };
}

async function startIngestFor(repo: string): Promise<IngestStart> {
  const project = await projectFor(repo);

  return startFirstIngest(project.settings, await project.repo.defaultBranch());
}
