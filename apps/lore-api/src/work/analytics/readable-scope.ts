import type { Pool, QueryResult, QueryResultRow } from "pg";

/** Repositories a person may read, as the repo guard reports them: `null` means every repository. */
export type ReadableRepos = string[] | null;

/** A SQL statement with the parameters it is bound to. */
export interface ScopedSql {
  sql: string;
  params: unknown[];
}

/** Repository names are compared lower-cased, as GitHub treats them. */
export function lowerRepos(readable: string[]): string[] {
  return readable.map((name) => name.toLowerCase());
}

/** The repository a metered call belongs to: its assembly run's, else its task's. A call with neither (a memory job) belongs to no repository, so a restricted reader never sees it. */
const CALL_REPO = `lower(COALESCE(
    (SELECT a.repo FROM pipeline.assembly_runs a WHERE a.id = c.assembly_line_id),
    (SELECT t.target_repo FROM pipeline.tasks t WHERE t.id = c.task_id)))`;

/** Rewrites every read of pipeline.llm_calls (keeping its alias) to read only calls of readable repositories, binding the names as the next parameter. */
export function scopeLlmCalls(
  sql: string,
  params: unknown[],
  readable: ReadableRepos,
): ScopedSql {
  if (!readable) {
    return { sql, params };
  }
  const slot = `$${params.length + 1}`;
  const scoped = sql.replace(
    /pipeline\.llm_calls( (?:l|lc))?(?![\w.])/g,
    (_match, alias: string | undefined) =>
      `(SELECT * FROM pipeline.llm_calls c WHERE ${CALL_REPO} = ANY(${slot})) AS${alias ?? " llm_calls"}`,
  );

  return { sql: scoped, params: [...params, lowerRepos(readable)] };
}

/** Runs a read of pipeline.llm_calls limited to the repositories a person can read. */
export function queryScopedCalls<T extends QueryResultRow = QueryResultRow>(
  pool: Pool,
  sql: string,
  params: unknown[],
  readable: ReadableRepos,
): Promise<QueryResult<T>> {
  const scoped = scopeLlmCalls(sql, params, readable);

  return pool.query<T>(scoped.sql, scoped.params);
}
