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
const REVOKE_HANDED = `${REVOKE_PREVIOUS} AND handed_to_person`;
const MARK_HANDED = `UPDATE pipeline.api_tokens SET handed_to_person = true WHERE id = $1`;

/** Who asks for the key: the stations on their own token (LORE_STATION_TOKEN), which write it into the repository's secret and keep no copy; a caller on the install's shared token, which may be a station without its own token or a person; or a person, who is handed the key's text. */
export type CiTokenAsker = "stations" | "shared-token" | "person";

/** Who asks for the key (a person when left out) and the install's CI auth mode recorded on the row. */
export interface CiTokenRequest {
  createdBy: string;
  ciAuth: string;
  askedBy?: CiTokenAsker;
}

/** What one mint revokes at once, and whether its key is stored as handed to a person. */
interface MintPolicy {
  revoke: string | null;
  handed: boolean;
}

/** On a token install the secret's write to GitHub can fail after the mint, so a mint the stations ask for revokes nothing: an older key goes only once a newer one has authenticated (`revokeSupersededCiTokens`). A person's mint revokes the keys people were handed and none that a secret may hold. The shared token revokes them all, as every mint on an identity install does (#4342). */
const TOKEN_INSTALL_REVOKES: Record<CiTokenAsker, string | null> = {
  stations: null,
  person: REVOKE_HANDED,
  "shared-token": REVOKE_PREVIOUS,
};

/** Mints the repository's CI key, recording the install's CI auth mode on its row (FR-484); which earlier keys it revokes is the mint's policy (FR-492). A row without its GitHub ids gets them first (FR-051). */
export async function rotateRepoCiToken(
  pool: Pool,
  repo: string,
  identityOf: RepoIdentityOf,
  request: CiTokenRequest,
): Promise<string> {
  const githubRepoId = await repoIdOf(pool, repo, identityOf);
  const policy = mintPolicy(request);

  warnOnSharedToken(repo, request);

  return runInTransaction(pool, async (tx) => {
    await recordAtMint(tx, repo, request.ciAuth);
    await revokeAtMint(tx, policy, githubRepoId);

    return mintCiKey(
      tx,
      { repo, createdBy: request.createdBy, githubRepoId },
      policy,
    );
  });
}

/** `token_moved` is recorded here, before GitHub holds the key (#4342 leaves that as it is). */
async function recordAtMint(
  tx: MintTx,
  repo: string,
  ciAuth: string,
): Promise<void> {
  await tx.query(RECORD_CI_AUTH, [repo, ciAuth]);

  if (ciAuth === "token") {
    await tx.query(RECORD_TOKEN_MOVED, [repo]);
  }
}

/** Only a key a person asked for is stored as handed to a person, on an install in either mode. Every other key keeps the column's default, as a key written by a lore-api of an earlier release does: a mint on the shared token may be a station's, and its key ends in a secret. */
function mintPolicy(request: CiTokenRequest): MintPolicy {
  const asker = request.askedBy ?? "person";

  return {
    revoke:
      request.ciAuth === "token"
        ? TOKEN_INSTALL_REVOKES[asker]
        : REVOKE_PREVIOUS,
    handed: asker === "person",
  };
}

async function revokeAtMint(
  tx: MintTx,
  policy: MintPolicy,
  githubRepoId: string,
): Promise<void> {
  if (policy.revoke) {
    await tx.query(policy.revoke, [githubRepoId]);
  }
}

/** A station that has no LORE_STATION_TOKEN asks with the shared token and cannot be told from a person, so its mint revokes the key the repository's secret holds before GitHub has the new one. */
function warnOnSharedToken(repo: string, request: CiTokenRequest): void {
  if (request.ciAuth === "token" && request.askedBy === "shared-token") {
    console.warn(
      `[ci-token] ${repo}: a CI token was minted on the shared install token, so every earlier token of the repository was revoked at once; set LORE_STATION_TOKEN on lore-api and the stations so that a token is revoked only after a newer one has been used`,
    );
  }
}

type MintTx = Parameters<typeof mintApiToken>[0];

async function mintCiKey(
  tx: MintTx,
  key: { repo: string; createdBy: string; githubRepoId: string },
  policy: MintPolicy,
): Promise<string> {
  const { token, row } = await mintApiToken(tx, {
    name: `ci:${key.repo}`,
    scopes: ["write"],
    createdBy: key.createdBy,
    expiresAt: null,
    kind: "ci",
    githubRepoId: key.githubRepoId,
  });

  if (policy.handed) {
    await tx.query(MARK_HANDED, [row.id]);
  }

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
