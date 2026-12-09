import type { IngestStart } from "@re-cinq/lore-shared";
import type { Pool } from "pg";
import { startFirstIngest } from "@re-cinq/lore-shared/onboard/index.js";
import { actingProjectFor } from "../../http/acting-project.js";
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
    startIngest: (repo) => startIngestFor(pool, repo),
    validate: (repo, ingest, storedAs) =>
      validateThroughGithub(pool, repo, ingest, storedAs),
    save: (repo, stored) => saveValidation(pool, repo, stored),
    log: (line) => console.log(line),
  };
}

async function startIngestFor(pool: Pool, repo: string): Promise<IngestStart> {
  const project = await actingProjectFor(repo, pool);

  return startFirstIngest(project.settings, await project.repo.defaultBranch());
}
