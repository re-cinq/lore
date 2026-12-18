// The repositories a person's token reaches across every connected organization's active installation, as one list (FR-579, FR-580): installations suspended, uninstalled or outside the allowlist are skipped, and one the person is not in contributes nothing.

import type { Pool } from "pg";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { PgGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-pg.js";
import type {
  fetchInstallationRepos,
  GithubRepo,
} from "../../outbound/github-user-client.js";
import { connectedOrgs } from "./maker-membership.js";

type FetchRepos = typeof fetchInstallationRepos;

/** The union of the person's repositories over those installations. An installation GitHub hides from the person (404) adds nothing; any other failure throws, so no partial list is taken for the whole. */
export async function connectedInstallationRepos(
  pool: Pool | null,
  token: string,
  fetchRepos: FetchRepos,
): Promise<GithubRepo[]> {
  const repos = await configuredInstallationRepos(pool, token, fetchRepos);

  if (!repos) {
    throw apiError(503)("github app installation not configured");
  }

  return repos;
}

/** The same union, or null while no installation is configured at all. */
export async function configuredInstallationRepos(
  pool: Pool | null,
  token: string,
  fetchRepos: FetchRepos,
): Promise<GithubRepo[] | null> {
  const ids = await installationIds(pool);

  if (!ids) {
    return null;
  }
  const lists = await readInstallationsBounded(ids, (id) =>
    readOne(fetchRepos, token, id),
  );
  const byName = new Map<string, GithubRepo>();

  for (const repo of lists.flat()) {
    byName.set(repo.full_name.toLowerCase(), repo);
  }

  return [...byName.values()];
}

/** The installations to ask, or null when none is configured: active ones on a connected organization; on a single-organization install with no recorded rows, the one in GITHUB_APP_INSTALLATION_ID (FR-561). */
async function installationIds(pool: Pool | null): Promise<string[] | null> {
  const recorded = pool ? await new PgGithubInstallations(pool).list() : [];
  const orgs = connectedOrgs();

  if (recorded.length === 0) {
    const fixed =
      orgs.length <= 1 ? process.env.GITHUB_APP_INSTALLATION_ID : undefined;

    return fixed ? [fixed] : null;
  }

  return recorded
    .filter((entry) => entry.suspendedAt === null)
    .filter(
      (entry) =>
        orgs.length === 0 || orgs.includes(entry.accountLogin.toLowerCase()),
    )
    .map((entry) => entry.installationId);
}

/** How many installations are read from GitHub at once, so a refresh across many organizations stays inside its rate limits (FR-563). */
const MAX_CONCURRENT_INSTALLATIONS = 4;

/** Reads every installation with at most `MAX_CONCURRENT_INSTALLATIONS` running at once; the first failure rejects and no further installation starts. */
async function readInstallationsBounded(
  ids: string[],
  readInstallation: (id: string) => Promise<GithubRepo[]>,
): Promise<GithubRepo[][]> {
  const repoLists = new Array<GithubRepo[]>(ids.length);
  const cursor = { next: 0 };
  const workerCount = Math.min(MAX_CONCURRENT_INSTALLATIONS, ids.length);

  await Promise.all(
    Array.from({ length: workerCount }, () =>
      drainInstallationQueue(ids, cursor, repoLists, readInstallation),
    ),
  );

  return repoLists;
}

async function drainInstallationQueue(
  ids: string[],
  cursor: { next: number },
  repoLists: GithubRepo[][],
  readInstallation: (id: string) => Promise<GithubRepo[]>,
): Promise<void> {
  try {
    while (cursor.next < ids.length) {
      const index = cursor.next++;

      repoLists[index] = await readInstallation(ids[index]);
    }
  } catch (err) {
    cursor.next = ids.length;
    throw err;
  }
}

async function readOne(
  fetchRepos: FetchRepos,
  token: string,
  installationId: string,
): Promise<GithubRepo[]> {
  try {
    return await fetchRepos(token, installationId);
  } catch (err) {
    if ((err as { status?: number }).status === 404) {
      return [];
    }
    throw err;
  }
}
