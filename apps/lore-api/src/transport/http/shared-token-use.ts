import type { Pool } from "pg";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export interface SharedTokenUseStore {
  query(sql: string, params: unknown[]): Promise<unknown>;
}

export interface SharedTokenUse {
  caller: string | null;
  githubRepoId: number | null;
  now: Date;
}

export async function recordSharedTokenUse(
  store: SharedTokenUseStore,
  { caller, githubRepoId, now }: SharedTokenUse,
): Promise<void> {
  await store.query(
    "INSERT INTO lore.shared_token_uses (used_at, caller, github_repo_id) VALUES ($1, $2, $3)",
    [now, caller, githubRepoId],
  );
}

export interface SharedTokenReadinessInput {
  startedAt: Date;
  lastUseAt: Date | null;
  now: Date;
}

export function sharedTokenReadiness({
  startedAt,
  lastUseAt,
  now,
}: SharedTokenReadinessInput): { ready: boolean; readyAt: Date } {
  const from = Math.max(startedAt.getTime(), lastUseAt?.getTime() ?? 0);
  const readyAt = new Date(from + WINDOW_MS);

  return { ready: now.getTime() >= readyAt.getTime(), readyAt };
}

const STALE_HEARTBEAT_MS = 15 * 60 * 1000;

// FR-126: before the first request, a window whose heartbeat is stale starts again; then the heartbeat is taken.
export async function startSharedTokenWindow(
  store: SharedTokenUseStore,
  now: Date,
): Promise<void> {
  await store.query(
    "UPDATE lore.shared_token_window SET started_at = $1 WHERE heartbeat_at < $2",
    [now, new Date(now.getTime() - STALE_HEARTBEAT_MS)],
  );
  await beatSharedTokenWindow(store, now);
}

export async function beatSharedTokenWindow(
  store: SharedTokenUseStore,
  now: Date,
): Promise<void> {
  await store.query("UPDATE lore.shared_token_window SET heartbeat_at = $1", [
    now,
  ]);
}

/** FR-120/FR-406: hands the principal the environment configures (null when the bearer is no configured token) back once its use is recorded; a use of the shared token that cannot be recorded is refused, and the stations token, which is not the shared token, records none. */
export async function withSharedTokenUseRecorded<
  Configured extends { stations?: boolean },
>(
  pool: Pool | null,
  principal: Configured | null,
  userAgent: string | null,
): Promise<Configured | null> {
  if (principal && !principal.stations) {
    await recordUseOrRefuse(pool, userAgent);
  }

  return principal;
}

async function recordUseOrRefuse(
  pool: Pool | null,
  userAgent: string | null,
): Promise<void> {
  try {
    enforceTrue(pool, Error, "no database");

    await recordSharedTokenUse(pool, {
      caller: userAgent,
      githubRepoId: null,
      now: new Date(),
    });
  } catch {
    throw apiError(503)("shared_token_use_unrecorded");
  }
}
