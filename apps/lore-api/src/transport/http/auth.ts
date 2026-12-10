// Cross-cutting auth primitives: the in-memory sliding-window rateLimit and per-client token resolution, used by bearer-scope and the healthz handler's own bearer check.

import type { Pool } from "pg";
import { createHash } from "node:crypto";
import { secretEquals } from "@re-cinq/lore-shared/lib/secret-equals.js";
import {
  reposSessionMayOpen,
  refreshedSession,
  repoListDueForRefresh,
  type SessionRepoState,
} from "../../work/auth/session-repo-refresh.js";
import { storedTokenHolder } from "../../work/auth/stored-token-holder.js";
import { makerStillMember } from "../../work/auth/maker-membership.js";
import { mintedOf, type Minted, type TokenNameRow } from "./minted-token.js";
import { resolveCiIdentity } from "./ci-identity-principal.js";
import { storedCiTokenPrincipal } from "./stored-ci-principal.js";
import type { StoredCiTokenRow } from "./stored-ci-principal.js";
import { withSharedTokenUseRecorded } from "./shared-token-use.js";
import {
  gatewayPrincipal,
  looksLikeGatewayToken,
  type GatewayVisit,
} from "./gateway-principal.js";
import { isStationToken, STATION_SCOPES } from "./station-token.js";
import { gatewayOwnPrincipal } from "./gateway-own-token.js";

// ── Rate limiter (in-memory sliding window) ─────────────────────────

export type RateBucket =
  "webhook" | "task" | "embed" | "ws" | "wsOpen" | "session" | "default";

const RATE_LIMITS: Record<RateBucket, number> = {
  webhook: 30,
  task: 60,
  embed: 1200,
  ws: 30,
  wsOpen: 30,
  // A person's web session: one page render reads many routes, and every tab shares the one token.
  session: 600,
  default: 200,
};

const WINDOW_MS = 60_000;
const MAX_WINDOWS = 20_000;
const SWEEP_EVERY = 1_000;

const windows = new Map<string, number[]>();
let sinceSweep = 0;

export function rateWindowCount(): number {
  return windows.size;
}

export function rateLimit(
  bucket: RateBucket,
  principal = "anonymous",
): boolean {
  const now = Date.now();

  sweepWhenDue(now);
  const timestamps = windowFor(`${bucket}|${principal}`, now);

  if (timestamps.length >= RATE_LIMITS[bucket]) {
    return false;
  }
  timestamps.push(now);

  return true;
}

function sweepWhenDue(now: number): void {
  if (++sinceSweep < SWEEP_EVERY && windows.size < MAX_WINDOWS) {
    return;
  }
  sinceSweep = 0;
  dropIdle(now);
  dropOldest();
}

function windowFor(key: string, now: number): number[] {
  const timestamps = windows.get(key) ?? [];

  windows.delete(key);
  windows.set(key, timestamps);

  while (timestamps.length > 0 && timestamps[0] <= now - WINDOW_MS) {
    timestamps.shift();
  }

  return timestamps;
}

function dropIdle(now: number): void {
  for (const [key, timestamps] of windows) {
    const last = timestamps.at(-1);

    if (last === undefined || last <= now - WINDOW_MS) {
      windows.delete(key);
    }
  }
}

function dropOldest(): void {
  for (const key of windows.keys()) {
    if (windows.size < MAX_WINDOWS) {
      return;
    }
    windows.delete(key);
  }
}

// ── Per-client token auth ───────────────────────────────────────────

export type TokenScope = "read" | "write" | "task" | "webhook" | "admin";

const ALL_SCOPES: TokenScope[] = ["read", "write", "task", "webhook", "admin"];

export interface UserIdentity {
  /** The id of the session row (`pipeline.api_tokens.id`) the person signed in with (FR-300). */
  sessionId?: string;
  /** The person's GitHub numeric user id, the key of every lock and revocation that concerns them. */
  githubId: number;
  login: string;
  name: string;
  avatarUrl: string | null;
  repos: string[];
  /** When the person signed in, and when that sign-in stops working. */
  startedAt: string;
  expiresAt: string | null;
}

/** Who a bearer token speaks for: its scopes, the person when it is a user's web session, and the hash a sign-out revokes it by. */
export interface Principal extends Minted {
  scopes: TokenScope[];
  user: UserIdentity | null;
  tokenHash: string | null;
  /** The verified CI run behind an identity token: its repository, the ref it ran on and that repository's default branch; null for every other principal. */
  ciIdentity?: CiIdentity | null;
  /** True for the stations token (LORE_STATION_TOKEN), which only the routes of its list accept. */
  stations?: boolean;
  /** True for the gateway's own token (LORE_GATEWAY_TOKEN), which only the routes of its list accept. */
  gatewayOwn?: boolean;
  /** The row recording this request's use of the shared token, which names its repository once the request is read (FR-326). */
  sharedTokenUseId?: number | null;
  /** The visit behind a gateway token, which may reach only the context routes of its run's repository; null for every other principal. */
  gateway?: GatewayVisit | null;
}

/** What a verified CI identity token says about its run, with the default branch read from the onboarded repository. */
export interface CiIdentity {
  repository: string;
  ref: string;
  defaultBranch: string;
  /** True for a repository's stored CI token, which is bound to the repository and not to a ref. */
  stored?: boolean;
}

interface TokenRow extends StoredCiTokenRow, TokenNameRow {
  reposRefreshedAt?: Date | null;
  encryptedTokens?: string | null;
  scopes: TokenScope[];
  kind?: string;
  login?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
  repos?: string[];
  github_repo_ids?: string[] | null;
  github_id?: string | number | null;
  membership_checked_at?: Date | null;
  startedAt: Date;
  expiresAt: Date | null;
}

// Resolves a bearer token to its principal (null if missing/invalid/revoked/expired); the legacy LORE_INGEST_TOKEN, compared in constant time, resolves to full access, and to no person, without a DB hit, and LORE_STATION_TOKEN to the stations principal and LORE_GATEWAY_TOKEN to the gateway's own, likewise.
export async function resolvePrincipal(
  pool: Pool | null,
  bearerToken: string,
  userAgent: string | null = null,
): Promise<Principal | null> {
  const configured = configuredPrincipal(bearerToken);

  if (configured || !pool) {
    return withSharedTokenUseRecorded(pool, configured, userAgent);
  }

  if (looksLikeGatewayToken(bearerToken)) {
    return gatewayPrincipal(pool, bearerToken);
  }

  const ciIdentity = await resolveCiIdentity(pool, bearerToken);

  if (ciIdentity) {
    return { scopes: ["write"], user: null, tokenHash: null, ciIdentity };
  }

  return lookupPrincipal(pool, hashOf(bearerToken));
}

/** The same principal with no use of the shared token recorded: for the readiness question alone, which asks about the token and must not start its quiet period again. */
export const resolvePrincipalUnrecorded = async (
  pool: Pool | null,
  bearerToken: string,
): Promise<Principal | null> =>
  configuredPrincipal(bearerToken) ??
  (pool ? resolvePrincipal(pool, bearerToken) : null);

function hashOf(bearerToken: string): string {
  return createHash("sha256").update(bearerToken).digest("hex");
}

// The principal of a token the environment configures, or null for any other bearer.
function configuredPrincipal(bearerToken: string): Principal | null {
  const legacyToken = process.env.LORE_INGEST_TOKEN;

  if (legacyToken && secretEquals(bearerToken, legacyToken)) {
    return { scopes: ALL_SCOPES, user: null, tokenHash: null };
  }

  if (isStationToken(bearerToken)) {
    return {
      scopes: STATION_SCOPES,
      user: null,
      tokenHash: null,
      stations: true,
    };
  }

  return gatewayOwnPrincipal(bearerToken);
}

// Resolves a bearer token to its granted scopes (null if missing/invalid/revoked/expired).
export async function resolveTokenScopes(
  pool: Pool | null,
  bearerToken: string,
): Promise<TokenScope[] | null> {
  return (await resolvePrincipal(pool, bearerToken))?.scopes ?? null;
}

// One UPDATE…RETURNING so a lookup also stamps last_used
const LOOKUP_PRINCIPAL_SQL = `UPDATE pipeline.api_tokens SET last_used = now()
       WHERE token_hash = $1 AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > now())
       RETURNING id, scopes, kind, name, login, display_name AS "displayName",
                 avatar_url AS "avatarUrl", repos, github_repo_ids, github_id, github_repo_id AS "githubRepoId", handed_to_person AS "handedToPerson", membership_checked_at,
                 repos_refreshed_at AS "reposRefreshedAt",
                 (SELECT encrypted_tokens FROM pipeline.user_session_tokens
                   WHERE token_id = pipeline.api_tokens.id) AS "encryptedTokens",
                 created_at AS "startedAt", expires_at AS "expiresAt"`;

async function lookupPrincipal(
  pool: Pool,
  tokenHash: string,
): Promise<Principal | null> {
  const { rows } = await pool.query<TokenRow>(LOOKUP_PRINCIPAL_SQL, [
    tokenHash,
  ]);

  if (rows.length === 0) {
    return null;
  }

  return principalFromRow(pool, rows[0], tokenHash);
}

async function principalFromRow(
  pool: Pool,
  row: TokenRow,
  tokenHash: string,
): Promise<Principal | null> {
  if (row.kind === "user" && row.github_id == null) {
    return null;
  }

  const session = await sessionOf(pool, row);

  if (!(await personIsStillMember(pool, row, session))) {
    return null;
  }

  if (row.kind === "ci") {
    return storedCiTokenPrincipal(pool, row, tokenHash);
  }
  const user = await userWithFreshRepos(pool, row, session);

  return { scopes: row.scopes, user, tokenHash, ...mintedOf(row) };
}

/** A session or a token a person minted holds only while its person is an active member of the org (FR-236, FR-041, FR-045, FR-046). */
async function personIsStillMember(
  pool: Pool,
  row: TokenRow,
  session: SessionRepoState,
): Promise<boolean> {
  if (row.github_id == null) {
    return true;
  }
  const checkedAt = row.membership_checked_at;
  const fresher = checkedAt && checkedAt > row.startedAt;
  const answeredAt = fresher ? checkedAt : row.startedAt;

  return makerStillMember(pool, {
    githubId: Number(row.github_id),
    login: row.login ?? null,
    answeredAt,
    listRefreshDue: row.kind === "user" && repoListDueForRefresh(session),
  });
}

/** A user session that stores no token of its own (a pairing's) borrows the same person's, found by their GitHub numeric user id (FR-424). */
async function sessionOf(pool: Pool, row: TokenRow): Promise<SessionRepoState> {
  const encryptedTokens = row.encryptedTokens ?? null;

  return {
    id: row.id,
    reposRefreshedAt: row.reposRefreshedAt ?? null,
    encryptedTokens,
    storedSessionId:
      row.kind !== "user" || encryptedTokens
        ? null
        : await storedTokenHolder(pool, row.id, row.github_id ?? null),
  };
}

async function userWithFreshRepos(
  pool: Pool,
  row: TokenRow,
  session: SessionRepoState,
): Promise<UserIdentity | null> {
  const user = userOf(row);

  if (user) {
    const fresh = await refreshedSession(pool, session, {
      repos: user.repos,
      repoIds: row.github_repo_ids ?? [],
    });

    user.repos = await reposSessionMayOpen(pool, fresh.repos, fresh.repoIds);
  }

  return user;
}

function userOf(row: TokenRow): UserIdentity | null {
  if (row.kind !== "user" || !row.login) {
    return null;
  }

  return {
    sessionId: row.id,
    githubId: Number(row.github_id),
    login: row.login,
    name: row.displayName ?? row.login,
    avatarUrl: row.avatarUrl ?? null,
    repos: row.repos ?? [],
    ...periodOf(row),
  };
}

function periodOf(row: TokenRow) {
  return {
    startedAt: row.startedAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

// Validates a per-client token against the DB for a required scope; used by healthz's own optional bearer check (guarded routes use the bearer-scope strategy instead).
export async function validateClientToken(
  pool: Pool | null,
  bearerToken: string,
  requiredScope: TokenScope,
): Promise<boolean> {
  const principal = await resolvePrincipal(pool, bearerToken);

  if (!principal || boundToRoutes(principal)) {
    return false;
  }

  const scopes = principal.scopes;

  return scopes.includes("admin") || scopes.includes(requiredScope);
}

// The stations token and the gateway's own token reach only the routes of their lists, and a visit's gateway token only the context routes of its run: no probe is on any (FR-161).
function boundToRoutes(principal: Principal): boolean {
  return Boolean(
    principal.stations || principal.gatewayOwn || principal.gateway,
  );
}
