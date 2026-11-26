// Lore's own record of what it mirrored into Utopia, read for the Utopia trace adapter: the documents of a kind with their status and the item ids pushed for a `code:` or `test:` key (`lore.utopia_pushed_items`), the repo's docs and test-coverage sources (`lore.utopia_kind_sources`) and the default branch's newest test report (`pipeline.test_reports`).

import type { PgPool } from "../../memory-store.js";
import type { DocKind, DocStatusPill } from "../../../domain/spec-status.js";
import type { ReportedRun } from "../../../domain/utopia/docs/mirrored-links.js";
import { parseTestDescriptors } from "../../../domain/test-report.js";
import { PgTestReports } from "../test-reports/test-reports-pg.js";
import { NO_COVERAGE_BASELINE, type CoverageBaseline } from "./trace-port.js";
import type { TestReportsRepository } from "../test-reports/test-reports-port.js";

/** One mirrored document as Lore recorded it. */
export interface ListedDoc {
  repo: string;
  path: string;
  status: DocStatusPill | null;
}

/** The knowledge base and the source holding a repo's `doc:<path>` items, or its `code:` and `test:` items. */
export interface DocsSource {
  kbId: string;
  sourceId: string;
}

/** What the Utopia trace adapter reads from Lore's own tables. */
export interface MirroredDocRecords {
  /** The documents of one kind mirrored for a repo, or for every repo when none is named, by repo then path. */
  listed(kind: DocKind, repo?: string): Promise<ListedDoc[]>;
  /** Null when the repo has no docs source yet. */
  docsSource(repo: string): Promise<DocsSource | null>;
  /** The source the repo's `code:`, `test:` and `stmt:` items are pushed to; null when it has none yet. */
  coverageSource(repo: string): Promise<DocsSource | null>;
  /** The item ids last pushed under one key, such as `code:src/a.ts` or `test:src/a.test.ts`; none when nothing was. */
  itemIds(repo: string, key: string): Promise<string[]>;
  /** The default branch's newest report, completed with the files earlier reports of the branch ran, the newest result of each, the repo's reports found whatever case CI named it in; undefined when CI sent none. */
  latestRun(repo: string): Promise<ReportedRun | undefined>;
  /** The commit of the last test report whose coverage the mirror pushed without a failed item; none before the first. */
  coverageBaseline(repo: string): Promise<CoverageBaseline>;
}

/** The `pipeline.ingest_state` kind the coverage mirror records its commit under once a report's push held. */
export const MIRRORED_COVERAGE_KIND = "utopia-coverage";

const COVERAGE_BASELINE_SQL = `SELECT commit_sha, updated_at FROM pipeline.ingest_state
  WHERE lower(repo) = lower($1) AND kind = $2`;

const LISTED_SQL = `SELECT repo, path, status FROM lore.utopia_pushed_items
  WHERE kind = $1 AND ($2::text IS NULL OR lower(repo) = lower($2))
  ORDER BY repo, path`;

const SOURCE_SQL = `SELECT kb_id AS "kbId", source_id AS "sourceId"
  FROM lore.utopia_kind_sources WHERE lower(repo) = lower($1) AND kind = $2`;

const ITEM_IDS_SQL = `SELECT external_ids AS ids FROM lore.utopia_pushed_items
  WHERE lower(repo) = lower($1) AND path = $2`;

/** The test files the mirror holds: a deleted one's `test:<path>` row is cleared to no ids (`tombstoneTestFiles`); a file that has tests always holds some. */
const MIRRORED_TESTS_SQL = `SELECT substr(path, 6) AS file, cardinality(external_ids) = 0 AS deleted
  FROM lore.utopia_pushed_items WHERE lower(repo) = lower($1) AND path LIKE 'test:%'`;

const DEFAULT_BRANCH_SQL = `SELECT COALESCE(default_branch, 'main') AS branch
  FROM lore.repos WHERE lower(full_name) = lower($1)`;

export class PgMirroredDocRecords implements MirroredDocRecords {
  constructor(
    private readonly pool: PgPool,
    private readonly reports: TestReportsRepository = new PgTestReports(pool),
  ) {}

  async listed(kind: DocKind, repo?: string): Promise<ListedDoc[]> {
    const { rows } = await this.pool.query<ListedDoc>(LISTED_SQL, [
      kind,
      repo ?? null,
    ]);

    return rows.map(({ repo: owner, path, status }) => ({
      repo: owner,
      path,
      status: status ?? null,
    }));
  }

  docsSource(repo: string): Promise<DocsSource | null> {
    return this.source(repo, "docs");
  }

  coverageSource(repo: string): Promise<DocsSource | null> {
    return this.source(repo, "test-coverage");
  }

  async itemIds(repo: string, key: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ ids: string[] }>(ITEM_IDS_SQL, [
      repo,
      key,
    ]);

    return rows.at(0)?.ids ?? [];
  }

  async coverageBaseline(repo: string): Promise<CoverageBaseline> {
    const { rows } = await this.pool.query<{
      commit_sha: string;
      updated_at: Date;
    }>(COVERAGE_BASELINE_SQL, [repo, MIRRORED_COVERAGE_KIND]);
    const row = rows.at(0);

    return row
      ? {
          commit: row.commit_sha,
          at: new Date(row.updated_at).toISOString(),
          source: "utopia-mirror",
        }
      : NO_COVERAGE_BASELINE;
  }

  private async source(repo: string, kind: string): Promise<DocsSource | null> {
    const { rows } = await this.pool.query<DocsSource>(SOURCE_SQL, [
      repo,
      kind,
    ]);

    return rows.at(0) ?? null;
  }

  /** Tests of a file the mirror tombstoned as deleted are left out: an earlier report of the branch still names them. A test file the mirror holds keeps its newest result however many reports ran without it. */
  async latestRun(repo: string): Promise<ReportedRun | undefined> {
    const [branch, mirrored] = await Promise.all([
      this.defaultBranch(repo),
      this.mirroredTestFiles(repo),
    ]);
    const report = await this.reports.newestEvidence(
      repo,
      branch,
      mirrored.live,
    );

    return report
      ? {
          tests: parseTestDescriptors(report.tests).filter(
            (test) => !mirrored.deleted.has(test.file),
          ),
          outcomes: report.outcomes,
          anchoredAt: report.anchoredAt,
        }
      : undefined;
  }

  private async defaultBranch(repo: string): Promise<string> {
    const { rows } = await this.pool.query<{ branch: string }>(
      DEFAULT_BRANCH_SQL,
      [repo],
    );

    return rows.at(0)?.branch ?? "main";
  }

  private async mirroredTestFiles(
    repo: string,
  ): Promise<{ live: string[]; deleted: Set<string> }> {
    const { rows } = await this.pool.query<{ file: string; deleted: boolean }>(
      MIRRORED_TESTS_SQL,
      [repo],
    );

    return {
      live: rows.filter((row) => !row.deleted).map((row) => row.file),
      deleted: new Set(
        rows.filter((row) => row.deleted).map((row) => row.file),
      ),
    };
  }
}
