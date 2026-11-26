/** A repository's own webhook secret (FR-371): generated once, sealed into lore.repos before GitHub is touched, and reused by every retry (FR-372, FR-375). */

import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { verifyGitHubSignature } from "@re-cinq/lore-shared/http/github-signature.js";
import { openSecret, sealSecret } from "../../outbound/secret-cipher.js";

const LABEL = "webhook secret";
const SELECT_SQL =
  "SELECT webhook_secret FROM lore.repos WHERE lower(full_name) = lower($1) LIMIT 1";
const STORE_SQL =
  "UPDATE lore.repos SET webhook_secret = $2 WHERE lower(full_name) = lower($1) AND webhook_secret IS NULL RETURNING webhook_secret";
const MARK_MOVED_SQL =
  "UPDATE lore.repos SET webhook_moved = true WHERE github_id = $1 AND NOT webhook_moved";

/** Whether the repository already holds a sealed secret of its own. */
export async function hasStoredSecret(
  pool: Pool,
  repo: string,
): Promise<boolean> {
  return (await storedSecret(pool, repo)) !== null;
}

type SecretRow = { webhook_secret: string | null };

/** The plaintext secret for the repository, or null when it has no row in lore.repos. */
export async function ensureRepoSecret(
  pool: Pool,
  repo: string,
  key: string,
): Promise<string | null> {
  const stored = await storedSecret(pool, repo);

  if (stored) {
    return openSecret(stored, key, LABEL);
  }
  const fresh = randomBytes(32).toString("hex");
  const { rows } = await pool.query<SecretRow>(STORE_SQL, [
    repo,
    sealSecret(fresh, key),
  ]);

  if (rows[0]?.webhook_secret) {
    return fresh;
  }
  const raced = await storedSecret(pool, repo);

  return raced ? openSecret(raced, key, LABEL) : null;
}

/** Marks the repository's webhook moved once a ping signed with its own secret has been verified (FR-373). */
export async function markMovedOnOwnPing(
  pool: Pool | null,
  ownSecret: string | undefined,
  repoGithubId: string | undefined,
  ping: { event: unknown; signature: string | undefined; raw: string },
): Promise<void> {
  if (!pool || !repoGithubId || ping.event !== "ping") {
    return;
  }

  if (!isVerifiedWithOwnSecret(ownSecret, ping.signature, ping.raw)) {
    return;
  }
  await pool.query(MARK_MOVED_SQL, [repoGithubId]);
}

async function storedSecret(pool: Pool, repo: string): Promise<string | null> {
  const { rows } = await pool.query<SecretRow>(SELECT_SQL, [repo]);

  return rows[0]?.webhook_secret ?? null;
}

function isVerifiedWithOwnSecret(
  ownSecret: string | undefined,
  signature: string | undefined,
  raw: string,
): boolean {
  return Boolean(
    ownSecret && signature && verifyGitHubSignature(ownSecret, signature, raw),
  );
}
