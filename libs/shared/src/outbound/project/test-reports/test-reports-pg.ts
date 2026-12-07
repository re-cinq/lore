import { createHash } from "node:crypto";
import type { PgPool } from "../../memory-store.js";
import { EvidenceMemo } from "./evidence-memo.js";
import { firstOf, fromRow, selectList } from "../../../lib/row.js";
import {
  TEST_REPORT_COLUMNS,
  TEST_REPORT_TABLE,
  type TestReport,
} from "../../../domain/models/test-report.js";
import {
  completedReportOf,
  evidenceWithHistory,
  filesNoneRan,
  reportWithHistory,
  type DatedRun,
  type EvidenceReport,
} from "./report-history.js";
import {
  REPORT_HISTORY_DEPTH,
  type NewTestReport,
  type TestReportRow,
  type TestReportsRepository,
} from "./test-reports-port.js";

const SELECT_COLUMNS = selectList(TEST_REPORT_COLUMNS);

/** The branch's reports with the repo matched by `lower(repo)`, which index `test_reports_repo_case_idx` (migration 0148) serves newest first. */
const BRANCH_REPORTS = `SELECT ${SELECT_COLUMNS} FROM ${TEST_REPORT_TABLE}
  WHERE lower(repo) = lower($1) AND branch = $2`;

const NEWEST_ON_BRANCH = `${BRANCH_REPORTS}
  ORDER BY received_at DESC, id DESC LIMIT 1`;

/** What the branch's reports are: the newest one's id, the instant it was received, to the microsecond, and how many the branch holds. A re-posted commit keeps its id and moves the instant; a commit re-posted under another branch leaves this one with a report fewer. Read from the index and the rows' fixed columns, without the reports themselves. */
const BRANCH_STAMP = `SELECT id::text || ' ' || received_at::text || ' ' || count(*) OVER () AS stamp
  FROM ${TEST_REPORT_TABLE}
  WHERE lower(repo) = lower($1) AND branch = $2
  ORDER BY received_at DESC, id DESC LIMIT 1`;

/** Received no later than report $3, compared in the database: a JavaScript Date drops the microseconds Postgres keeps. */
const BEFORE_HEAD = `id <> $3::bigint AND received_at <= (
  SELECT received_at FROM ${TEST_REPORT_TABLE} WHERE id = $3::bigint)`;

const EARLIER_ON_BRANCH = `${BRANCH_REPORTS} AND ${BEFORE_HEAD}
  ORDER BY received_at DESC, id DESC LIMIT $4`;

/** Per file, one walk of the same index newest first that stops at the first earlier report whose tests name the file; only that file's tests and their outcomes, the report's commit and the commit the file ran at, leave the database, not the whole report. */
const LAST_RUN_OF_EACH = `SELECT ran.commit, mine.tests, theirs.outcomes,
    CASE WHEN ran.ran_at ? wanted.file
      THEN jsonb_build_object(wanted.file, ran.ran_at -> wanted.file) END AS "ranAt"
  FROM unnest($4::text[]) AS wanted(file)
  CROSS JOIN LATERAL (
    SELECT commit, tests, outcomes, ran_at FROM ${TEST_REPORT_TABLE}
     WHERE lower(repo) = lower($1) AND branch = $2 AND ${BEFORE_HEAD}
       AND tests @> jsonb_build_array(jsonb_build_object('file', wanted.file))
     ORDER BY received_at DESC, id DESC LIMIT 1
  ) AS ran
  CROSS JOIN LATERAL (
    SELECT COALESCE(jsonb_agg(test), '[]'::jsonb) AS tests
      FROM jsonb_array_elements(ran.tests) AS test WHERE test->>'file' = wanted.file
  ) AS mine
  CROSS JOIN LATERAL (
    SELECT COALESCE(jsonb_object_agg(outcome.key, outcome.value), '{}'::jsonb) AS outcomes
      FROM jsonb_each(ran.outcomes) AS outcome
     WHERE outcome.key IN (SELECT test->>'id' FROM jsonb_array_elements(mine.tests) AS test)
  ) AS theirs`;

/** A re-posted commit replaces its row whole, the files' run commits with it. */
const UPSERT_LATEST = `INSERT INTO ${TEST_REPORT_TABLE} (repo, commit, branch, tests, outcomes, ran_at)
  VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb)
  ON CONFLICT (repo, commit) DO UPDATE
    SET branch = EXCLUDED.branch,
        tests = EXCLUDED.tests,
        outcomes = EXCLUDED.outcomes,
        ran_at = EXCLUDED.ran_at,
        received_at = now()
  RETURNING ${SELECT_COLUMNS}`;

/** The driver hands `id` back as a bigint string already; jsonb columns arrive parsed. */
function toRow(row: Record<string, unknown>): TestReportRow {
  const report = fromRow<TestReport>(TEST_REPORT_COLUMNS, row);

  return { ...report, id: String(report.id) };
}

const evidenceOnPool = new WeakMap<
  PgPool,
  EvidenceMemo<EvidenceReport | null>
>();

/** The completed reports kept for a pool: a request builds its own adapter, so the adapters over one pool share what they keep. */
function evidenceOn(pool: PgPool): EvidenceMemo<EvidenceReport | null> {
  const kept = evidenceOnPool.get(pool) ?? new EvidenceMemo();

  evidenceOnPool.set(pool, kept);

  return kept;
}

/** Postgres-backed {@link TestReportsRepository}; the upsert keys on the UNIQUE (repo, commit) from migration 0069. */
export class PgTestReports implements TestReportsRepository {
  private readonly evidence: EvidenceMemo<EvidenceReport | null>;

  constructor(private readonly pool: PgPool) {
    this.evidence = evidenceOn(pool);
  }

  async upsertLatest(report: NewTestReport): Promise<TestReportRow> {
    const { rows } = await this.pool.query<Record<string, unknown>>(
      UPSERT_LATEST,
      [
        report.repo,
        report.commit,
        report.branch,
        JSON.stringify(report.tests),
        JSON.stringify(report.outcomes),
        report.ranAt ? JSON.stringify(report.ranAt) : null,
      ],
    );

    return toRow(rows[0]);
  }

  async latestForBranch(
    repo: string,
    branch: string,
  ): Promise<TestReportRow | null> {
    const { rows } = await this.pool.query<Record<string, unknown>>(
      `SELECT ${SELECT_COLUMNS} FROM ${TEST_REPORT_TABLE}
        WHERE repo = $1 AND branch = $2
        ORDER BY received_at DESC, id DESC
        LIMIT 1`,
      [repo, branch],
    );
    const row = firstOf(rows);

    return row ? toRow(row) : null;
  }

  async forCommit(repo: string, commit: string): Promise<TestReportRow | null> {
    const { rows } = await this.pool.query<Record<string, unknown>>(
      `SELECT ${SELECT_COLUMNS} FROM ${TEST_REPORT_TABLE}
        WHERE repo = $1 AND commit = $2`,
      [repo, commit],
    );
    const row = firstOf(rows);

    return row ? toRow(row) : null;
  }

  async forCommitWithHistory(
    repo: string,
    commit: string,
  ): Promise<TestReportRow | null> {
    return completedReportOf(this, repo, commit);
  }

  async withHistory(head: TestReportRow): Promise<TestReportRow> {
    const { rows } = await this.pool.query<Record<string, unknown>>(
      `SELECT ${SELECT_COLUMNS} FROM ${TEST_REPORT_TABLE}
        WHERE repo = $1 AND branch = $2 AND commit <> $3 AND received_at <= $4
        ORDER BY received_at DESC, id DESC
        LIMIT $5`,
      [
        head.repo,
        head.branch,
        head.commit,
        head.receivedAt,
        REPORT_HISTORY_DEPTH,
      ],
    );

    return reportWithHistory(head, rows.map(toRow));
  }

  /** Loads the branch's reports once per pool for one state of the branch and set of files: the answer is kept until the branch's newest report, the number of its reports or the files asked for change, and is shared by its callers, who must not change it. */
  async newestEvidence(
    repo: string,
    branch: string,
    files: readonly string[],
  ): Promise<EvidenceReport | null> {
    const { rows } = await this.pool.query<{ stamp: string }>(BRANCH_STAMP, [
      repo,
      branch,
    ]);
    const newest = firstOf(rows);

    if (!newest) {
      return null;
    }

    return this.evidence.read(
      `${repo.toLowerCase()}\n${branch}`,
      `${newest.stamp}\n${filesKeyOf(files)}`,
      () => this.loadedEvidence(repo, branch, files),
    );
  }

  private async loadedEvidence(
    repo: string,
    branch: string,
    files: readonly string[],
  ): Promise<EvidenceReport | null> {
    const head = firstOf(await this.rowsOf(NEWEST_ON_BRANCH, [repo, branch]));

    if (!head) {
      return null;
    }
    const before = [repo, branch, head.id];
    const earlier = await this.rowsOf(EARLIER_ON_BRANCH, [
      ...before,
      REPORT_HISTORY_DEPTH,
    ]);
    const missing = filesNoneRan([head, ...earlier], files);
    const older = missing.length
      ? await this.lastRunsOf([...before, missing])
      : [];

    return evidenceWithHistory(head, [...earlier, ...older]);
  }

  /** Each run holds one file none of the earlier rows ran, so it goes after them in any order and no Date-rounded re-sort is needed. */
  private async lastRunsOf(params: unknown[]): Promise<DatedRun[]> {
    const { rows } = await this.pool.query<DatedRun>(LAST_RUN_OF_EACH, params);

    return rows;
  }

  private async rowsOf(
    sql: string,
    params: unknown[],
  ): Promise<TestReportRow[]> {
    const { rows } = await this.pool.query<Record<string, unknown>>(
      sql,
      params,
    );

    return rows.map(toRow);
  }
}

/** One short key for a set of files, whatever their order; the paths are encoded as JSON, so no path can pass for two. */
function filesKeyOf(files: readonly string[]): string {
  const sorted = [...new Set(files)].sort();

  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
}
