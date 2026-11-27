// Resolves a verified GitHub Actions OIDC identity token to its CI identity and recorded default branch (FR-070, FR-074).

import type { Pool } from "pg";
import { recordRefusedIdentityToken } from "@re-cinq/lore-shared/otel/metrics.js";
import type { CiIdentity } from "./auth.js";
import { verifyIdentityToken } from "./ci-identity-token.js";

/** The CI identity a valid identity token (JWT shaped, verified) carries; null for any other bearer. */
export async function resolveCiIdentity(
  pool: Pool,
  bearerToken: string,
): Promise<CiIdentity | null> {
  if (bearerToken.split(".").length !== 3) {
    return null;
  }
  const claims = await verifiedClaimsOrRecordRefusal(pool, bearerToken);

  return claims
    ? {
        repository: String(claims.repository),
        ref: String(claims.ref),
        defaultBranch: await defaultBranchOf(pool, claims),
      }
    : null;
}

async function verifiedClaimsOrRecordRefusal(
  pool: Pool,
  bearerToken: string,
): Promise<Record<string, unknown> | null> {
  const claims = await verifyIdentityToken(pool, bearerToken, {
    githubHost: process.env.GITHUB_HOST,
    audience: process.env.LORE_API_URL,
  });

  if (!claims) {
    recordRefusedIdentityToken();
  }

  return claims;
}

async function defaultBranchOf(
  pool: Pool,
  claims: Record<string, unknown>,
): Promise<string> {
  const { rows } = await pool.query<{ default_branch: string | null }>(
    "SELECT default_branch FROM lore.repos WHERE github_id = $1 AND owner_id = $2 LIMIT 1",
    [claims.repository_id, claims.repository_owner_id],
  );

  // A repository row that records no default branch is taken to use "main".
  return rows[0]?.default_branch ?? "main";
}
