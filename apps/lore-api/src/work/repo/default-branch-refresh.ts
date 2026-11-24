// Brings every identified repository row's default branch up to GitHub's, once per lore-api start and in the background, so a branch renamed on GitHub after onboarding does not stay stale (FR-051, FR-157).
import type { Pool } from "pg";
import type { RepoIdentityOf } from "../tokens/repo-ci-token.js";
import {
  githubIdentity,
  resolvedGithubIdentity,
} from "./github-repo-identity.js";

/** Lookups in flight at once, so a start does not burst GitHub's secondary rate limit. */
export const REFRESH_CONCURRENCY = 4;

/** A lookup GitHub has not answered by then is given up; the row keeps what it records. */
export const LOOKUP_TIMEOUT_MS = 15_000;

const SELECT_IDENTIFIED = `SELECT full_name FROM lore.repos WHERE github_id IS NOT NULL`;

// Written only while the row holds the id GitHub gives for its name, so a name now held by another repository records nothing.
const RECORD_BRANCH = `UPDATE lore.repos SET default_branch = $3
  WHERE full_name = $1 AND github_id = $2 AND default_branch IS DISTINCT FROM $3`;

/** Writes GitHub's current default branch on every row with a GitHub id whose id GitHub still gives for its name; a row GitHub does not answer for keeps its value, and a row with none is taken to use "main" (FR-051, FR-157). */
export async function refreshDefaultBranches(
  pool: Pool,
  identityOf: RepoIdentityOf = githubIdentity,
): Promise<void> {
  const { rows } = await pool.query<{ full_name: string }>(SELECT_IDENTIFIED);
  const repos = rows.map(({ full_name }) => full_name);
  const timedLookup: RepoIdentityOf = (repo) =>
    identityOf(repo, AbortSignal.timeout(LOOKUP_TIMEOUT_MS));

  await eachAtMost(REFRESH_CONCURRENCY, repos, (repo) =>
    refreshBranch(pool, repo, timedLookup),
  );
}

/** Runs `run` over every repository with at most `limit` running at once. */
async function eachAtMost(
  limit: number,
  repos: string[],
  run: (repo: string) => Promise<void>,
): Promise<void> {
  const queue = [...repos];
  const worker = async () => {
    for (let repo = queue.shift(); repo !== undefined; repo = queue.shift()) {
      await run(repo);
    }
  };

  await Promise.all(Array.from({ length: limit }, worker));
}

async function refreshBranch(
  pool: Pool,
  repo: string,
  identityOf: RepoIdentityOf,
): Promise<void> {
  const identity = await resolvedGithubIdentity(repo, identityOf);

  if (!identity) {
    return;
  }
  await pool.query(RECORD_BRANCH, [repo, identity.id, identity.defaultBranch]);
}
