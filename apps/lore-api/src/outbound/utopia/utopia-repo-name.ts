// The one spelling of a repository's name that Utopia sees, and the one row its mirror settings live in (specs/utopia-graph-mirror FR22.15): the name Lore holds the repository under in `lore.repos`, whatever case an ingest spelled it in, so an item's name, an edge's end and a statement's reference do not change with the caller's spelling, and the mirror's settings are read from and written to that row. Lore's own lookups (the coverage ledger, the stored test reports, the code graph, the push ledger) keep the name as the caller gave it.

import type { Pool } from "pg";

type Queryable = Pick<Pool, "query">;

const HELD_SQL =
  "SELECT full_name FROM lore.repos WHERE lower(full_name) = lower($1)";

/** What a name finds in `lore.repos`: the row named exactly so, or else the one row it matches in any case; none, with the number of rows found, when it matches none or several apart only in case. */
export type HeldRepo = { name: string } | { name: null; rows: number };

export async function heldRepo(db: Queryable, repo: string): Promise<HeldRepo> {
  const { rows } = await db.query<{ full_name: string }>(HELD_SQL, [repo]);
  const names = rows.map((row) => row.full_name);
  const [only] = names;

  if (names.includes(repo)) {
    return { name: repo };
  }

  return names.length === 1
    ? { name: only }
    : { name: null, rows: names.length };
}

/** Logs a name two or more repositories hold apart only in case, which no spelling may pick one of. */
export function logAmbiguous(repo: string, rows: number, effect: string): void {
  console.warn(
    `[utopia-mirror] ${repo}: ${rows} repositories have this name apart only in case; ${effect}`,
  );
}

/** The name Lore holds the repository under; the name as given when Lore holds none, or holds two repositories named apart only in case, which is logged. */
export async function utopiaRepoName(
  db: Queryable,
  repo: string,
): Promise<string> {
  const held = await heldRepo(db, repo);

  if (held.name === null && held.rows > 1) {
    logAmbiguous(repo, held.rows, "Utopia's names keep it as given");
  }

  return held.name ?? repo;
}

/** The `WHERE` condition of a write to the row {@link heldRepo} finds for the name `param`: the row named exactly so, or else the one row it matches in any case, so the write lands on none of two named apart only in case unless one is named exactly so. */
export function heldRowSql(param: string): string {
  return `(full_name = ${param} OR (lower(full_name) = lower(${param}) AND NOT EXISTS (SELECT 1 FROM lore.repos exact WHERE exact.full_name = ${param}) AND (SELECT count(*) FROM lore.repos twin WHERE lower(twin.full_name) = lower(${param})) = 1))`;
}
