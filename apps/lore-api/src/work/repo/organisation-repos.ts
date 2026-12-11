import type { Pool } from "pg";
import {
  getInstallationRepos,
  type InstallationRepo,
} from "./installation-repos.js";
import { getOnboardedRepos } from "./repo-onboard.js";

export interface OrganisationRepo {
  fullName: string;
  owner: string;
  name: string;
  visibility: "public" | "private" | "internal" | null;
  onboarded: boolean;
  /** Carried for the route's filter; the answer leaves it out. */
  archived?: boolean;
}

/** Every repository the App's installations reach, each told onboarded or not. */
export async function organisationRepos(
  pool: Pool,
): Promise<OrganisationRepo[]> {
  const [installed, onboarded] = await Promise.all([
    getInstallationRepos(),
    getOnboardedRepos(pool),
  ]);

  return withOnboarded(
    installed,
    onboarded.map((repo) => repo.fullName),
  );
}

export function withOnboarded(
  installed: InstallationRepo[],
  onboardedNames: string[],
): OrganisationRepo[] {
  const onboarded = new Set(onboardedNames.map((name) => name.toLowerCase()));

  return installed.map((repo) => ({
    fullName: repo.full_name,
    owner: repo.owner,
    name: repo.name,
    visibility: repo.visibility ?? null,
    onboarded: onboarded.has(repo.full_name.toLowerCase()),
    archived: repo.archived,
  }));
}
