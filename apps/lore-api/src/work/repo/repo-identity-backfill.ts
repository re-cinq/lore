// Gives every repository row without GitHub's numeric ids the ones GitHub answers through the App installation, so the repo guard refuses only a row GitHub does not answer for (FR-051, FR-052).
import type { Pool } from "pg";
import type { RepoIdentityOf } from "../tokens/repo-ci-token.js";
import {
  githubIdentity,
  resolvedGithubIdentity,
} from "./github-repo-identity.js";

const SELECT_UNRESOLVED = `SELECT full_name FROM lore.repos WHERE github_id IS NULL OR owner_id IS NULL`;

// An id another row already holds is not recorded: both rows would then be refused (FR-053), so this row stays without one for an operator.
const RECORD_IDENTITY = `UPDATE lore.repos r SET github_id = COALESCE(r.github_id, $2), owner_id = COALESCE(r.owner_id, $3),
    default_branch = CASE WHEN COALESCE(r.github_id, $2) = $2 THEN $4 ELSE r.default_branch END
  WHERE r.full_name = $1 AND NOT EXISTS (SELECT 1 FROM lore.repos o WHERE o.github_id = $2 AND o.full_name <> $1)`;

/** Records GitHub's ids and default branch on every row that lacks the ids and returns the rows left without, which stay refused (FR-051, FR-052). */
export async function backfillRepoIdentities(
  pool: Pool,
  identityOf: RepoIdentityOf = githubIdentity,
): Promise<string[]> {
  const { rows } = await pool.query<{ full_name: string }>(SELECT_UNRESOLVED);
  const recorded = await Promise.all(
    rows.map(({ full_name }) => recordedIdentity(pool, full_name, identityOf)),
  );

  return rows
    .map(({ full_name }) => full_name)
    .filter((_, index) => !recorded[index]);
}

async function recordedIdentity(
  pool: Pool,
  repo: string,
  identityOf: RepoIdentityOf,
): Promise<boolean> {
  const identity = await resolvedGithubIdentity(repo, identityOf);

  if (!identity) {
    return false;
  }
  const { rowCount } = await pool.query(RECORD_IDENTITY, [
    repo,
    identity.id,
    identity.ownerId,
    identity.defaultBranch,
  ]);

  return Boolean(rowCount);
}
