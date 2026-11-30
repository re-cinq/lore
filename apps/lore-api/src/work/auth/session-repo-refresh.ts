// Keeps a person's session repository list at most five minutes old: past that age the list is read again from GitHub with their stored token, replaced only when every page was read, and refused when GitHub gives no fresh answer (FR-032, FR-033, FR-039, FR-140).

import type { Pool } from "pg";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import {
  fetchInstallationRepos,
  type GithubRepo,
} from "../../outbound/github-user-client.js";
import { configuredInstallationRepos } from "./connected-installation-repos.js";
import { freshAccessToken } from "./user-token-refresh.js";

export const REPOS_MAX_AGE_MS = 5 * 60_000;

export interface SessionRepoState {
  id: string;
  reposRefreshedAt: Date | null;
  encryptedTokens: string | null;
  /** The session holding the stored token that acts for this one: its own, or the same person's (FR-424). */
  storedSessionId?: string | null;
}

interface RefreshSettings {
  holderId: string;
}

const REPLACE = `UPDATE pipeline.api_tokens SET repos = $2, repos_refreshed_at = now() WHERE id = $1`;
const REPLACE_WITH_IDS = `UPDATE pipeline.api_tokens SET repos = $2, github_repo_ids = $3, repos_refreshed_at = now() WHERE id = $1`;

export interface SessionRepoList {
  repos: string[];
  /** The GitHub numeric ids of `repos`, in the same order; empty for a list that was never given ids (FR-050). */
  repoIds: string[];
}

/** The person's repository list, read again when older than five minutes. A failed refresh leaves the previous list and its old timestamp in place and refuses the read; the next request asks GitHub again. */
export async function refreshedRepos(
  pool: Pool,
  session: SessionRepoState,
  kept: string[],
  fetchRepos: typeof fetchInstallationRepos = fetchInstallationRepos,
): Promise<string[]> {
  const settings = refreshSettings(session);

  if (!settings) {
    return kept;
  }

  const repos = await readFreshRepos(pool, settings, fetchRepos);

  if (!repos) {
    return kept;
  }

  await pool.query(REPLACE, [session.id, repos.map((repo) => repo.full_name)]);

  return repos.map((repo) => repo.full_name);
}

/** The same refresh, keeping the numeric ids with the names so access follows the repository and not its name (FR-050). */
export async function refreshedSession(
  pool: Pool,
  session: SessionRepoState,
  kept: SessionRepoList,
  fetchRepos: typeof fetchInstallationRepos = fetchInstallationRepos,
): Promise<SessionRepoList> {
  const settings = refreshSettings(session);

  if (!settings) {
    return kept;
  }

  const all = await readFreshRepos(pool, settings, fetchRepos);

  if (!all) {
    return kept;
  }
  const fresh = sessionRepoListOf(all);

  await pool.query(REPLACE_WITH_IDS, [session.id, fresh.repos, fresh.repoIds]);

  return fresh;
}

function sessionRepoListOf(repos: GithubRepo[]): SessionRepoList {
  return {
    repos: repos.map((repo) => repo.full_name),
    repoIds: repos.flatMap((repo) =>
      repo.id === undefined ? [] : [String(repo.id)],
    ),
  };
}

const SELECT_HELD_BY_IDS_OR_NAMES = `SELECT full_name, github_id FROM lore.repos WHERE github_id = ANY($1::text[]) OR lower(full_name) = ANY($2::text[])`;

/** What a session may open now: the repositories Lore holds under the session's GitHub ids, by their current names, and every listed repository no Lore row holds yet, by its name, so it can still be onboarded. A name a Lore row holds is reached only through that row's id, so a repository that takes another's name does not take its access (FR-050). A session minted before ids were recorded keeps its names until its next refresh records them. */
export async function reposSessionMayOpen(
  pool: Pool,
  names: string[],
  repoIds: string[],
): Promise<string[]> {
  if (repoIds.length === 0) {
    return names;
  }
  const { rows } = await pool.query<{
    full_name: string;
    github_id: string | null;
  }>(SELECT_HELD_BY_IDS_OR_NAMES, [
    repoIds,
    names.map((name) => name.toLowerCase()),
  ]);

  return openableNames(rows, names, repoIds);
}

function openableNames(
  rows: Array<{ full_name: string; github_id: string | null }>,
  names: string[],
  repoIds: string[],
): string[] {
  const sessionIds = new Set(repoIds);
  const heldByIds = rows
    .filter((row) => row.github_id !== null && sessionIds.has(row.github_id))
    .map((row) => row.full_name);
  const heldNames = new Set(rows.map((row) => row.full_name.toLowerCase()));
  const awaitingOnboarding = names.filter(
    (name) => !heldNames.has(name.toLowerCase()),
  );

  return [...heldByIds, ...awaitingOnboarding];
}

async function readFreshRepos(
  pool: Pool,
  settings: RefreshSettings,
  fetchRepos: typeof fetchInstallationRepos,
): Promise<GithubRepo[] | null> {
  try {
    const accessToken = await freshAccessToken(pool, settings.holderId);

    return await configuredInstallationRepos(pool, accessToken, fetchRepos);
  } catch {
    throw apiError(503)(
      "repository list is stale and GitHub gave no fresh answer",
    );
  }
}

/** Whether this request reads the list again from GitHub. */
export function repoListDueForRefresh(session: SessionRepoState): boolean {
  return refreshSettings(session) !== null;
}

/** What a refresh needs, or null while the list is fresh or the session holds no stored user token. */
function refreshSettings(session: SessionRepoState): RefreshSettings | null {
  const key = process.env.LORE_USER_TOKEN_ENCRYPTION_KEY;
  const holderId = holderOf(session);

  if (!isStale(session) || !holderId) {
    return null;
  }

  return key ? { holderId } : null;
}

function holderOf(session: SessionRepoState): string | null {
  if (session.storedSessionId) {
    return session.storedSessionId;
  }

  return session.encryptedTokens ? session.id : null;
}

function isStale(session: SessionRepoState): boolean {
  const refreshedAt = session.reposRefreshedAt;

  return !refreshedAt || Date.now() - refreshedAt.getTime() >= REPOS_MAX_AGE_MS;
}
