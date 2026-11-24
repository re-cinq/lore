import { errorMessage } from "@re-cinq/lore-shared";
import { getOctokit } from "../../outbound/github-client.js";
import type { RepoIdentity, RepoIdentityOf } from "../tokens/repo-ci-token.js";

/** GitHub's ids and default branch for a repository, read through the App, which may read during a person's request. */
export const githubIdentity: RepoIdentityOf = async (repo, signal) => {
  const [owner, name] = repo.split("/");
  const { repos } = (await getOctokit({ repo })).rest;
  const { data: repository } = await repos.get({
    owner,
    repo: name,
    request: { signal },
  });

  return {
    id: String(repository.id),
    ownerId: String(repository.owner.id),
    defaultBranch: repository.default_branch,
  };
};

/** GitHub's answer for the repository, or none: a failed lookup leaves the row without ids, which refuses it to every caller until the backfill resolves it (FR-051, FR-052). */
export async function resolvedGithubIdentity(
  fullName: string,
  identityOf: RepoIdentityOf = githubIdentity,
): Promise<RepoIdentity | undefined> {
  try {
    return await identityOf(fullName);
  } catch (err) {
    console.error(
      `[repo-identity] No GitHub id for ${fullName}:`,
      errorMessage(err),
    );

    return undefined;
  }
}

/** Whether GitHub, asked through the App installation, names the repository by an id other than the one recorded on its row: the name now belongs to a different repository. A lookup GitHub does not answer refuses too, so a private repository is never passed unchecked (FR-050). */
export async function githubNamesAnotherId(
  fullName: string,
  recordedId: string,
  identityOf: RepoIdentityOf = githubIdentity,
): Promise<boolean> {
  const answer = await resolvedGithubIdentity(fullName, identityOf);

  return answer?.id !== recordedId;
}
