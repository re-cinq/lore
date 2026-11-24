// A repository row with no GitHub id, or an id another row holds, is refused to every caller until an operator resolves it (FR-052, FR-053).
import type { Pool } from "pg";

/** Whether a repository's row is refused to every caller. */
export type IdentityRefused = (repo: string) => Promise<boolean>;

const SELECT_IDENTITY = `SELECT r.github_id,
  (SELECT count(o.id)::int FROM lore.repos o WHERE o.github_id = r.github_id) AS id_count
  FROM lore.repos r WHERE lower(r.full_name) = lower($1)`;

/** Whether the repository's row has no github_id, or shares it with another row; a repository with no row is left to its route to refuse. */
export function repoIdentityRefused(
  getPool: () => Pool | null,
): IdentityRefused {
  return async (repo) => {
    const pool = getPool();

    if (!pool) {
      return false;
    }
    const rows = await identityRows(pool, repo);

    return rows.some((row) => row.github_id === null || row.id_count > 1);
  };
}

type IdentityRow = { github_id: string | null; id_count: number };

/** Read on a checked-out client, so the guard's read never takes a turn in the route's own pool queries; a pool that cannot check one out reads on itself. */
async function identityRows(pool: Pool, repo: string): Promise<IdentityRow[]> {
  if (typeof pool.connect !== "function") {
    return (await pool.query<IdentityRow>(SELECT_IDENTITY, [repo])).rows;
  }
  const client = await pool.connect();

  try {
    return (await client.query<IdentityRow>(SELECT_IDENTITY, [repo])).rows;
  } finally {
    client.release();
  }
}
