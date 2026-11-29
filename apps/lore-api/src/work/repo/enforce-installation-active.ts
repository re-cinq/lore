import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { GithubInstallationsRepository } from "@re-cinq/lore-shared/project/github-installations/github-installations-port.js";

/** FR-584: onboarding and manual run starts are refused while the repository's organization has suspended or uninstalled the GitHub App. Reads never call this, so stored knowledge stays readable. A deployment with no recorded installation at all does not run on the App, so there is nothing to pause. */
export async function enforceInstallationActive(
  installations: Pick<GithubInstallationsRepository, "findByAccount" | "list">,
  repo: string,
): Promise<void> {
  const owner = repo.split("/")[0] ?? "";
  const installation = await installations.findByAccount(owner);

  if (installation?.suspendedAt === null) {
    return;
  }
  const paused =
    installation !== null || (await installations.list()).length > 0;

  enforceTrue(
    !paused,
    apiError(403),
    `${owner}'s GitHub App installation is suspended or uninstalled; ${repo} is paused until it is active again`,
  );
}
