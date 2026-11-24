// A repository row with no GitHub id, or an id another row holds, is refused to every caller until an operator resolves it (FR-052, FR-053).
import type { Pool, QueryResultRow } from "pg";

/** Whether a repository's row is refused to every caller. */
export type IdentityRefused = (repo: string) => Promise<boolean>;

/** Whether Lore has onboarded a repository. */
export type RepoOnboarded = (repo: string) => Promise<boolean>;

const SELECT_IDENTITY = `SELECT r.github_id,
  (SELECT count(o.id)::int FROM lore.repos o WHERE o.github_id = r.github_id) AS id_count
  FROM lore.repos r WHERE lower(r.full_name) = lower($1)`;

const SELECT_ONBOARDED = `SELECT 1 AS onboarded FROM lore.repos WHERE lower(full_name) = lower($1)`;

/** Whether the repository's row has no github_id, or shares it with another row; a repository with no row is left to its route to refuse. */
export function repoIdentityRefused(
  getPool: () => Pool | null,
): IdentityRefused {
  return async (repo) => {
    const pool = getPool();

    if (!pool) {
      return false;
    }
    const rows = await repoRows<IdentityRow>(pool, SELECT_IDENTITY, repo);

    return rows.some((row) => row.github_id === null || row.id_count > 1);
  };
}

/** Whether the repository has a row in `lore.repos`, which onboarding writes before it opens its pull request; a server with no database leaves the answer to its route (FR-497). */
export function repoOnboarded(getPool: () => Pool | null): RepoOnboarded {
  return async (repo) => {
    const pool = getPool();

    if (!pool) {
      return true;
    }

    return (await repoRows(pool, SELECT_ONBOARDED, repo)).length > 0;
  };
}

type IdentityRow = { github_id: string | null; id_count: number };

/** Read on a checked-out client, so the guard's read never takes a turn in the route's own pool queries; a pool that cannot check one out reads on itself. */
async function repoRows<Row extends QueryResultRow>(
  pool: Pool,
  sql: string,
  repo: string,
): Promise<Row[]> {
  if (typeof pool.connect !== "function") {
    return (await pool.query<Row>(sql, [repo])).rows;
  }
  const client = await pool.connect();

  try {
    return (await client.query<Row>(sql, [repo])).rows;
  } finally {
    client.release();
  }
}
