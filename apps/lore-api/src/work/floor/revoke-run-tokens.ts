// Revokes marked installation tokens at GitHub and deletes the stored token once GitHub confirmed or the token expired; every pass reads the table anew, so a restart loses nothing (specs/machine-callers-own-credentials FR-456..FR-460).
import type { PgPool } from "@re-cinq/lore-shared";
import { PlatformGitHub } from "@re-cinq/lore-shared/project/lib/platform-github.js";
import {
  expirePastExpiryTokens,
  listMarkedTokens,
  markTokenRevoked,
  type MarkedToken,
} from "../../outbound/installation-token-store.js";
import { openSecret } from "../../outbound/secret-cipher.js";

export const REVOKE_RUN_TOKENS_INTERVAL_MS = 60_000;

export interface RevokeSeams {
  revoke: (token: string) => Promise<void>;
  encryptionKey: string;
}

/** Runs a pass every minute, never two at once; returns the stop function. */
export function startRevokeRunTokensWorker(
  getPool: () => Pick<PgPool, "query"> | null,
  seams: () => RevokeSeams | null = () => revokeSeamsFromEnv(process.env),
): () => void {
  // Load octokit now, so the first pass does not wait on the module load.
  import("octokit").catch(() => undefined);
  const timer = setInterval(
    singleFlightPass(getPool, seams),
    REVOKE_RUN_TOKENS_INTERVAL_MS,
  );

  timer.unref();

  return () => clearInterval(timer);
}

/** The seams of this deployment: GitHub revokes with the token itself, and the key opens the stored one; none without a key. */
export function revokeSeamsFromEnv(env: NodeJS.ProcessEnv): RevokeSeams | null {
  const encryptionKey = env.LORE_USER_TOKEN_ENCRYPTION_KEY;

  if (!encryptionKey) {
    return null;
  }
  const github = new PlatformGitHub(env);

  return {
    encryptionKey,
    revoke: (token) => github.revokeInstallationToken(token),
  };
}

function singleFlightPass(
  getPool: () => Pick<PgPool, "query"> | null,
  seams: () => RevokeSeams | null,
): () => void {
  let running = false;

  return () => {
    const db = getPool();
    const resolved = seams();

    if (!db || !resolved || running) {
      return;
    }
    running = true;
    revokeRunTokensPass(db, resolved)
      .catch(warnPassFailed)
      .finally(() => {
        running = false;
      });
  };
}

function warnPassFailed(error: unknown): void {
  console.warn("[revoke-run-tokens] pass failed", error);
}

/** One pass: expires the rows past their expiry, then revokes each marked token; a token GitHub does not confirm stays marked and is tried again. */
export async function revokeRunTokensPass(
  db: Pick<PgPool, "query">,
  seams: RevokeSeams,
): Promise<void> {
  await expirePastExpiryTokens(db);

  for (const marked of await listMarkedTokens(db)) {
    await revokeMarkedToken(db, seams, marked);
  }
}

async function revokeMarkedToken(
  db: Pick<PgPool, "query">,
  seams: RevokeSeams,
  marked: MarkedToken,
): Promise<void> {
  try {
    const token = openSecret(
      marked.encryptedToken,
      seams.encryptionKey,
      "installation token",
    );

    await revokeOrSettle(seams, token);
    await markTokenRevoked(db, marked.id);
  } catch (error) {
    console.warn(
      `[revoke-run-tokens] token ${marked.id} not revoked: ${failureOf(error)}`,
    );
  }
}

/** GitHub answers 401 to a token it already revoked: the token no longer works, which is what revoking is for. */
async function revokeOrSettle(seams: RevokeSeams, token: string) {
  try {
    await seams.revoke(token);
  } catch (error) {
    if (statusOf(error) !== 401) {
      throw error;
    }
  }
}

function statusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;

  return typeof status === "number" ? status : undefined;
}

function failureOf(error: unknown): string {
  const status = statusOf(error);

  if (status !== undefined) {
    return `status ${status}`;
  }

  return error instanceof Error ? error.message : String(error);
}
