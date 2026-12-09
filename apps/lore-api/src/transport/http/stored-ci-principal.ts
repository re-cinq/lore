// Resolves a stored repository CI token row (`kind: 'ci'`) to its repository-bound principal via `lore.repos.github_id` (FR-078).

import type { Pool } from "pg";
import type { Principal } from "./auth.js";
import { revokeSupersededCiTokens } from "./ci-token-superseded.js";

/** What the lookup read of a stored CI token's row. */
export interface StoredCiTokenRow {
  id: string;
  githubRepoId?: string | null;
  /** True for a token minted at a person's direct request; false for one the repository's secret may hold (#4342). */
  handedToPerson?: boolean | null;
}

/** The repository's principal. A token that was handed to no person may be what the repository's secret holds, and its use is what revokes the repository's older CI tokens (#4342); the use of a token handed to a person revokes nothing. */
export async function storedCiTokenPrincipal(
  pool: Pool,
  row: StoredCiTokenRow,
  tokenHash: string,
): Promise<Principal | null> {
  const principal = await storedCiPrincipal(pool, row.githubRepoId, tokenHash);

  if (principal?.ciIdentity && !row.handedToPerson) {
    await revokeSupersededCiTokens(
      pool,
      row.id,
      principal.ciIdentity.repository,
    );
  }

  return principal;
}

// A stored CI token follows its repository's numeric id across renames; unbound, unmatched or ambiguous ids resolve to no principal (FR-078).
export async function storedCiPrincipal(
  pool: Pool,
  githubRepoId: string | null | undefined,
  tokenHash: string,
): Promise<Principal | null> {
  if (!githubRepoId) {
    return null;
  }
  const repo = await onlyRepoWithId(pool, githubRepoId);

  if (!repo) {
    return null;
  }

  return storedCiOf(repo, tokenHash);
}

function storedCiOf(
  repo: { full_name: string; default_branch: string | null },
  tokenHash: string,
): Principal {
  return {
    scopes: ["write"],
    user: null,
    tokenHash,
    ciIdentity: {
      repository: repo.full_name,
      ref: "",
      defaultBranch: repo.default_branch ?? "main",
      stored: true,
    },
  };
}

async function onlyRepoWithId(pool: Pool, githubId: string) {
  const { rows } = await pool.query<{
    full_name: string;
    default_branch: string | null;
  }>("SELECT full_name, default_branch FROM lore.repos WHERE github_id = $1", [
    githubId,
  ]);

  return rows.length === 1 ? rows[0] : null;
}
