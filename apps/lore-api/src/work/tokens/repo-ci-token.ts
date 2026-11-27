// A repository's own CI key: a stored `ci` token bound to the repository's GitHub numeric id (FR-078), which onboarding writes into the repository's LORE_INGEST_TOKEN secret in place of the shared admin token (FR-277, FR-278, FR-492).
import type { Pool } from "pg";
import { runInTransaction } from "@re-cinq/lore-shared";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { mintApiToken } from "./mint-token.js";

/** A repository's GitHub numeric id, its owner's and its default branch, as GitHub answers them. */
export interface RepoIdentity {
  id: string;
  ownerId: string;
  defaultBranch: string;
}

/** Asks GitHub for the repository's identity; a signal, when given, ends a lookup that takes too long. */
export type RepoIdentityOf = (
  repo: string,
  signal?: AbortSignal,
) => Promise<RepoIdentity>;

const SELECT_REPO = `SELECT github_id FROM lore.repos WHERE full_name = $1`;
const SELECT_OTHER_WITH_ID = `SELECT full_name FROM lore.repos WHERE github_id = $1 AND full_name <> $2`;
const RECORD_IDENTITY = `UPDATE lore.repos SET github_id = $2, owner_id = $3, default_branch = $4 WHERE full_name = $1`;
const RECORD_CI_AUTH = `UPDATE lore.repos SET ci_auth_mode = $2, token_moved = token_moved OR $2 = 'token' WHERE full_name = $1`;
const RECORD_TOKEN_MOVED = `UPDATE lore.repos SET token_moved = true WHERE full_name = $1`;
const REVOKE_PREVIOUS = `UPDATE pipeline.api_tokens SET revoked_at = now()
  WHERE kind = 'ci' AND github_repo_id = $1 AND revoked_at IS NULL`;

/** Who asks for the key and the install's CI auth mode recorded on the row. */
export interface CiTokenRequest {
  createdBy: string;
  ciAuth: string;
}

/** Mints the repository's CI key, recording the install's CI auth mode on its row (FR-484), and revokes every earlier one, so a repository holds one working key; a row without its GitHub ids gets them first (FR-051). */
export async function rotateRepoCiToken(
  pool: Pool,
  repo: string,
  identityOf: RepoIdentityOf,
  request: CiTokenRequest,
): Promise<string> {
  const githubRepoId = await repoIdOf(pool, repo, identityOf);

  return runInTransaction(pool, async (tx) => {
    await tx.query(RECORD_CI_AUTH, [repo, request.ciAuth]);
    await tx.query(REVOKE_PREVIOUS, [githubRepoId]);

    if (request.ciAuth === "token") {
      await tx.query(RECORD_TOKEN_MOVED, [repo]);
    }

    return mintCiKey(tx, repo, request.createdBy, githubRepoId);
  });
}

async function mintCiKey(
  tx: Parameters<typeof mintApiToken>[0],
  repo: string,
  createdBy: string,
  githubRepoId: string,
): Promise<string> {
  const { token } = await mintApiToken(tx, {
    name: `ci:${repo}`,
    scopes: ["write"],
    createdBy,
    expiresAt: null,
    kind: "ci",
    githubRepoId,
  });

  return token;
}

/** The row's recorded GitHub id, or GitHub's answer recorded on it; refused when no row holds the repository, or another row already holds its id (FR-053). */
async function repoIdOf(
  pool: Pool,
  repo: string,
  identityOf: RepoIdentityOf,
): Promise<string> {
  const { rows } = await pool.query<{ github_id: string | null }>(SELECT_REPO, [
    repo,
  ]);

  enforceTrue(rows.length === 1, apiError(404), "repo not onboarded");
  const recorded = rows[0].github_id;

  if (recorded) {
    return recorded;
  }

  return recordIdentity(pool, repo, await identityOf(repo));
}

async function recordIdentity(
  pool: Pool,
  repo: string,
  identity: RepoIdentity,
): Promise<string> {
  const { rows } = await pool.query(SELECT_OTHER_WITH_ID, [identity.id, repo]);

  enforceTrue(
    rows.length === 0,
    apiError(409),
    "another repository row holds this repository's GitHub id",
  );
  await pool.query(RECORD_IDENTITY, [
    repo,
    identity.id,
    identity.ownerId,
    identity.defaultBranch,
  ]);

  return identity.id;
}

/** Whether the repository's workflows were moved onto GitHub identity tokens, so re-onboarding writes the moved form (FR-513). */
export async function repoWorkflowMoved(
  pool: Pool,
  repo: string,
): Promise<boolean> {
  const { rows } = await pool.query<{ workflow_moved: boolean | null }>(
    `SELECT workflow_moved FROM lore.repos WHERE full_name = $1`,
    [repo],
  );

  return rows[0]?.workflow_moved === true;
}
