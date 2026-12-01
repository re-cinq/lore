import type Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { recordSharedTokenUseMetric } from "@re-cinq/lore-shared/otel/metrics.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_QUIET_DAYS = 30;

/** The path of the readiness question, which is asked about the shared token and is no use of it. */
export const READINESS_PATH = "/api/shared-token/readiness";

/** How many days the shared token must go unused before it is reported ready for withdrawal: LORE_SHARED_TOKEN_QUIET_DAYS, a whole number of 1 or more, else 30. A value that is set and is no such number throws, so lore-api does not start counting a period nobody asked for. */
export function sharedTokenQuietDays(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.LORE_SHARED_TOKEN_QUIET_DAYS?.trim();

  if (!raw) {
    return DEFAULT_QUIET_DAYS;
  }

  enforceTrue(
    /^[1-9]\d*$/.test(raw),
    Error,
    "LORE_SHARED_TOKEN_QUIET_DAYS must be a whole number of days, 1 or more",
  );

  return Number(raw);
}

/** FR-121: the shared admin token is withdrawn when lore-api's environment holds none, which is also when `configuredPrincipal` stops accepting it. */
export function sharedTokenWithdrawn(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return !env.LORE_INGEST_TOKEN;
}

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
): Promise<number | null> {
  const row = firstRow<{ id?: number | string }>(
    await store.query(
      "INSERT INTO lore.shared_token_uses (used_at, caller, github_repo_id) VALUES ($1, $2, $3) RETURNING id",
      [now, caller, githubRepoId],
    ),
  );

  return row?.id === undefined ? null : Number(row.id);
}

/** FR-326: stamps a recorded use with the GitHub numeric id of the repository the request named; a repository Lore does not hold, or holds without an id, leaves it null. */
export async function attributeSharedTokenUse(
  store: SharedTokenUseStore,
  useId: number,
  repository: string,
): Promise<void> {
  const githubId = await lookupGithubRepoId(store, repository);

  if (githubId !== null) {
    await store.query(
      "UPDATE lore.shared_token_uses SET github_repo_id = $1 WHERE id = $2",
      [githubId, useId],
    );
  }
}

async function lookupGithubRepoId(
  store: SharedTokenUseStore,
  repository: string,
): Promise<number | null> {
  const row = firstRow<{ github_id?: string | number | null }>(
    await store.query(
      "SELECT github_id FROM lore.repos WHERE lower(full_name) = lower($1)",
      [repository],
    ),
  );
  const raw = row?.github_id;

  return raw != null && /^\d+$/.test(`${raw}`) ? Number(raw) : null;
}

function firstRow<T>(result: unknown): T | undefined {
  const rows = (result as { rows?: T[] } | undefined)?.rows;

  return rows?.[0];
}

export interface SharedTokenReadinessInput {
  startedAt: Date;
  lastUseAt: Date | null;
  now: Date;
  /** The quiet period in days; 30 when left out. */
  quietDays?: number;
}

export function sharedTokenReadiness({
  startedAt,
  lastUseAt,
  now,
  quietDays = DEFAULT_QUIET_DAYS,
}: SharedTokenReadinessInput): { ready: boolean; readyAt: Date } {
  const from = Math.max(startedAt.getTime(), lastUseAt?.getTime() ?? 0);
  const readyAt = new Date(from + quietDays * DAY_MS);

  return { ready: now.getTime() >= readyAt.getTime(), readyAt };
}

const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;
const STALE_HEARTBEAT_MS = 15 * 60 * 1000;

/** FR-126: before the first request a stale window starts again; while running, the heartbeat is taken every five minutes. */
export function registerSharedTokenWindow(
  server: Hapi.Server,
  getPool: () => Pool | null,
): void {
  let timer: NodeJS.Timeout | undefined;

  server.ext("onPreStart", async () => {
    const pool = getPool();

    if (pool && (await sharedTokenWindowStarted(pool))) {
      timer = heartbeatTimer(pool);
    }
  });
  server.ext("onPreStop", () => clearInterval(timer));
}

async function sharedTokenWindowStarted(pool: Pool): Promise<boolean> {
  try {
    await startSharedTokenWindow(pool, new Date());

    return true;
  } catch (error) {
    console.warn("[shared-token] window start failed", error);

    return false;
  }
}

function heartbeatTimer(pool: Pool): NodeJS.Timeout {
  const timer = setInterval(() => {
    beatSharedTokenWindow(pool, new Date()).catch((error: unknown) =>
      console.warn("[shared-token] heartbeat failed", error),
    );
  }, HEARTBEAT_INTERVAL_MS);

  timer.unref();

  return timer;
}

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

/** FR-120/FR-406: hands the principal the environment configures (null when the bearer is no configured token) back once its use is recorded; a use of the shared token that cannot be recorded is refused, and the stations token and the gateway's own token, which are not the shared token, record none. */
export async function withSharedTokenUseRecorded<
  Configured extends {
    stations?: boolean;
    gatewayOwn?: boolean;
    sharedTokenUseId?: number | null;
  },
>(
  pool: Pool | null,
  principal: Configured | null,
  userAgent: string | null,
): Promise<Configured | null> {
  if (principal && !principal.stations && !principal.gatewayOwn) {
    const sharedTokenUseId = await recordUseOrRefuse(pool, userAgent);

    recordSharedTokenUseMetric(userAgent);

    return sharedTokenUseId === null
      ? principal
      : { ...principal, sharedTokenUseId };
  }

  return principal;
}

async function recordUseOrRefuse(
  pool: Pool | null,
  userAgent: string | null,
): Promise<number | null> {
  try {
    enforceTrue(pool, Error, "no database");

    return await recordSharedTokenUse(pool, {
      caller: userAgent,
      githubRepoId: null,
      now: new Date(),
    });
  } catch {
    throw apiError(503)("shared_token_use_unrecorded");
  }
}
