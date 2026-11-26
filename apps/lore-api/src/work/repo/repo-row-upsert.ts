// The repository's lore.repos row, written at onboarding with GitHub's numeric ids and default branch, refused when those ids would clash with another row's or its own (FR-050, FR-053).
import type { PoolClient } from "pg";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { RepoIdentity } from "../tokens/repo-ci-token.js";
import { ciAuthMode } from "../ci-auth-mode.js";

export interface RepoRow {
  fullName: string;
  owner: string;
  name: string;
  github?: RepoIdentity;
}

const SELECT_OTHER_HOLDER = `SELECT full_name FROM lore.repos WHERE github_id = $1 AND lower(full_name) <> lower($2)`;

/** Refused with 409 when another row holds GitHub's id for the repository, or its own row records a different id than GitHub gives for its name (FR-050, FR-053). */
export async function upsertRepo(
  client: PoolClient,
  { fullName, owner, name, github }: RepoRow,
): Promise<string> {
  await enforceIdUnclaimed(client, fullName, github);
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO lore.repos (owner, name, full_name, github_id, owner_id, default_branch, ci_auth_mode, workflow_moved) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (full_name) DO UPDATE SET onboarded_at = now(), github_id = COALESCE(lore.repos.github_id, EXCLUDED.github_id), owner_id = COALESCE(lore.repos.owner_id, EXCLUDED.owner_id), default_branch = COALESCE(EXCLUDED.default_branch, lore.repos.default_branch), ci_auth_mode = COALESCE(lore.repos.ci_auth_mode, EXCLUDED.ci_auth_mode), workflow_moved = lore.repos.workflow_moved OR EXCLUDED.workflow_moved
       WHERE lore.repos.github_id IS NULL OR EXCLUDED.github_id IS NULL OR lore.repos.github_id = EXCLUDED.github_id
       RETURNING id`,
    upsertParams({ fullName, owner, name, github }),
  );

  enforceTrue(
    rows.length === 1,
    apiError(409),
    `${fullName}'s row records a different GitHub id than GitHub gives for this name`,
  );

  return rows[0].id;
}

const NO_GITHUB_ANSWER = { id: null, ownerId: null, defaultBranch: null };

function upsertParams({ fullName, owner, name, github }: RepoRow): unknown[] {
  const answer = github ?? NO_GITHUB_ANSWER;
  const mode = ciAuthMode(process.env);

  return [
    owner,
    name,
    fullName,
    answer.id,
    answer.ownerId,
    answer.defaultBranch,
    mode,
    mode === "identity",
  ];
}

async function enforceIdUnclaimed(
  client: PoolClient,
  fullName: string,
  github: RepoRow["github"],
): Promise<void> {
  if (!github) {
    return;
  }
  const { rows } = await client.query<{ full_name: string }>(
    SELECT_OTHER_HOLDER,
    [github.id, fullName],
  );

  enforceTrue(
    rows.length === 0,
    apiError(409),
    `another repository row already holds ${fullName}'s GitHub id`,
  );
}
