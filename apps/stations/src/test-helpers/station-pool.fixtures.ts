/** Answers the queries an onboard station makes on the process's pool, so a test of the production station needs no database: the run's recorded start, the repository's row and the audit rows it writes. */
export interface AnsweredPool {
  statements: Array<{ sql: string; params: unknown[] }>;
  auditRows(): unknown[][];
}

export interface PoolAnswers {
  /** Whether the repository's onboarding pull request has merged; true by default, an Update setup. */
  merged?: boolean;
  start?: {
    start_kind: string;
    actor_github_id: string | null;
    github_repo_id: string;
  };
  /** Makes the insert of this audit event fail. */
  failAudit?: string;
}

const SCHEDULE_START = {
  start_kind: "schedule",
  actor_github_id: null,
  github_repo_id: "9001",
};

/** The repositories the stations build once keep the pool they were built on, so every answered pool reads the answers of the newest call. */
let live: { answers: PoolAnswers; statements: AnsweredPool["statements"] } = {
  answers: {},
  statements: [],
};

export function answerPoolQueries(
  pool: { query: unknown },
  answers: PoolAnswers = {},
): AnsweredPool {
  const statements: AnsweredPool["statements"] = [];

  live = { answers, statements };
  pool.query = (sql: string, params: unknown[] = []) => {
    live.statements.push({ sql, params });

    return answered(sql, params, live.answers);
  };

  return {
    statements,
    auditRows: () =>
      statements
        .filter(({ sql }) => sql.includes("INSERT INTO pipeline.audit_log"))
        .map(({ params }) => params),
  };
}

function answered(
  sql: string,
  params: unknown[],
  answers: PoolAnswers,
): Promise<{ rows: unknown[]; rowCount: number }> {
  if (sql.includes("INSERT INTO pipeline.audit_log")) {
    return params.includes(answers.failAudit)
      ? Promise.reject(new Error("audit log unavailable"))
      : rowsOf([]);
  }

  if (sql.includes("FROM lore.run_starts")) {
    return rowsOf([answers.start ?? SCHEDULE_START]);
  }

  return rowsOf(
    sql.includes("FROM lore.repos") ? [repoRow(params, answers)] : [],
  );
}

function repoRow(params: unknown[], answers: PoolAnswers) {
  return {
    id: "repo-1",
    full_name: params[0],
    github_id: "9001",
    onboarding_pr_merged: answers.merged ?? true,
    settings: {},
  };
}

function rowsOf(rows: unknown[]) {
  return Promise.resolve({ rows, rowCount: rows.length });
}
