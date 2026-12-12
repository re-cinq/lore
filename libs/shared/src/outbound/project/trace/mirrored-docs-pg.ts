// Lore's own record of what it mirrored into Utopia, read for the Utopia trace adapter: the documents of a kind with their status and the item ids pushed for a `code:` or `test:` key (`lore.utopia_pushed_items`), the repo's docs and test-coverage sources (`lore.utopia_kind_sources`) and the default branch's newest test report (`pipeline.test_reports`).

import type { PgPool } from "../../memory-store.js";
import type { StoredTestRanges } from "../../../domain/utopia/test-coverage/stored-items.js";
import type { DocKind, DocStatusPill } from "../../../domain/spec-status.js";
import type { ReportedRun } from "../../../domain/utopia/docs/mirrored-links.js";
import { parseTestDescriptors } from "../../../domain/test-report.js";
import { PgTestReports } from "../test-reports/test-reports-pg.js";
import { NO_COVERAGE_BASELINE, type CoverageBaseline } from "./trace-port.js";
import type { TestReportsRepository } from "../test-reports/test-reports-port.js";
import {
  edgeStatesOf,
  type EdgeStates,
} from "../../../domain/utopia/edges/edge-phases.js";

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

export type CoverageFileEntry =
  { ranges: StoredTestRanges[] } | { ids: string[] };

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
  /** Returns stored ranges or the item ids to read for each known test path. */
  indexedCoverage?(
    repo: string,
    sourcePath: string,
    testPaths: readonly string[],
  ): Promise<ReadonlyMap<string, CoverageFileEntry> | null>;
  /** The default branch's newest report, completed with the files earlier reports of the branch ran, the newest result of each, the repo's reports found whatever case CI named it in; undefined when CI sent none. */
  latestRun(repo: string): Promise<ReportedRun | undefined>;
  /** Where each relation stands in the repo's mirror (`settings.utopia.edge_relations`), which decides what its code reads follow; every relation at `statements` for a repo that names none, or whose states are impossible. */
  edgeStates(repo: string): Promise<EdgeStates>;
  /** The commit of the last test report whose coverage the mirror pushed without a failed item, none before the first; and the source files whose code the mirror pushed since it began mirroring that report, whose ranges may count from definitions other than the report's. */
  coverageBaseline(repo: string): Promise<CoverageBaseline>;
}

/** The `pipeline.ingest_state` kind the coverage mirror records its commit under once a report's push held. */
export const MIRRORED_COVERAGE_KIND = "utopia-coverage";

/** The kind the coverage mirror records a report's commit under when it begins mirroring it, kept once the report is published: the time the code a report's ranges count from could first have moved. */
export const MIRRORED_COVERAGE_BEGAN_KIND = `${MIRRORED_COVERAGE_KIND}-began`;

/** A ledger row that is a file's own under its `code:` or `test:` key ($prefix): it carries no document kind and every id it holds names that file, so a document whose path merely starts like such a key, which carries a kind or `stmt:` and `doc:` ids, is none; a file whose items were all tombstoned holds no ids and still is one. */
const fileRowOf = (prefix: string, row: string) =>
  `${row}.path LIKE '${prefix}%' AND ${row}.kind IS NULL
    AND NOT EXISTS (SELECT 1 FROM unnest(${row}.external_ids) AS held(id)
      WHERE NOT starts_with(held.id, '${prefix}' || substr(${row}.path, ${prefix.length + 1})))`;

/** The coverage commit, and the source files whose `code:` items were pushed since the mirroring of its report began; every one of them when no such time is recorded for that commit, since then nothing proves which definitions its ranges count from. */
const COVERAGE_BASELINE_SQL = `SELECT s.commit_sha, s.updated_at,
    ARRAY(SELECT substr(p.path, 6) FROM lore.utopia_pushed_items p
      WHERE lower(p.repo) = lower(s.repo) AND ${fileRowOf("code:", "p")}
        AND p.updated_at >= COALESCE((SELECT b.updated_at FROM pipeline.ingest_state b
          WHERE lower(b.repo) = lower(s.repo) AND b.kind = $3
            AND b.commit_sha = s.commit_sha), '-infinity')
      ORDER BY p.path) AS moved
  FROM pipeline.ingest_state s
  WHERE lower(s.repo) = lower($1) AND s.kind = $2`;

const LISTED_SQL = `SELECT repo, path, status FROM lore.utopia_pushed_items
  WHERE kind = $1 AND ($2::text IS NULL OR lower(repo) = lower($2))
  ORDER BY repo, path`;

const SOURCE_SQL = `SELECT kb_id AS "kbId", source_id AS "sourceId"
  FROM lore.utopia_kind_sources WHERE lower(repo) = lower($1) AND kind = $2`;

const INDEXED_COVERAGE_SQL = `SELECT substr(p.path, 6) AS path, c.ranges,
    CASE WHEN m.repo IS NULL THEN p.external_ids END AS ids
  FROM lore.utopia_pushed_items p
  LEFT JOIN lore.utopia_coverage_by_file m ON m.repo = lower(p.repo) AND m.test_key = p.path
    AND m.source_path = '' AND m.recorded_at = p.updated_at
  LEFT JOIN lore.utopia_coverage_by_file c ON c.repo = m.repo AND c.test_key = m.test_key
    AND c.source_path = $2 AND c.recorded_at = m.recorded_at
  WHERE lower(p.repo) = lower($1) AND p.path = ANY($3::text[])`;

interface IndexedCoverageRow {
  path: string;
  ranges: StoredTestRanges[] | null;
  ids: string[] | null;
}

function indexedCoverageEntry({
  path,
  ranges,
  ids,
}: IndexedCoverageRow): [string, CoverageFileEntry] {
  return [path, ids === null ? { ranges: ranges ?? [] } : { ids }];
}

function fallbackForMissingIndex(error: unknown): null {
  if (pgErrorCode(error) === "42P01") {
    return null;
  }
  throw error;
}

function pgErrorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;
}

const ITEM_IDS_SQL = `SELECT external_ids AS ids FROM lore.utopia_pushed_items
  WHERE lower(repo) = lower($1) AND path = $2`;

/** The test files the mirror holds: a deleted one's `test:<path>` row is cleared to no ids (`tombstoneTestFiles`) and its edge sets are deleted with it. A file that has tests holds item ids, or, once its links are all edges and it pushes no item (specs/utopia-graph-mirror FR22.6), the keys of its edge sets: landed under `/edge-sets:test:<path>`, or still to write under `/edge-sets-open:test:<path>` (an open delete there starts with `-`). */
const MIRRORED_TESTS_SQL = `SELECT substr(t.path, 6) AS file,
    cardinality(t.external_ids) = 0 AND NOT EXISTS (
      SELECT 1 FROM lore.utopia_pushed_items e, unnest(e.external_ids) AS held(id)
      WHERE lower(e.repo) = lower(t.repo)
        AND (e.path = '/edge-sets:' || t.path
          OR (e.path = '/edge-sets-open:' || t.path AND NOT starts_with(held.id, '-')))) AS deleted
  FROM lore.utopia_pushed_items t WHERE lower(t.repo) = lower($1) AND ${fileRowOf("test:", "t")}`;

const EDGE_STATES_SQL = `SELECT settings->'utopia'->'edge_relations' AS states
  FROM lore.repos WHERE lower(full_name) = lower($1)`;

const DEFAULT_BRANCH_SQL = `SELECT COALESCE(default_branch, 'main') AS branch
  FROM lore.repos WHERE lower(full_name) = lower($1)`;

/** The published coverage commit, when it was recorded, and the code files pushed since its report began. */
function baselineOf(
  commit: string,
  recorded: Date,
  moved: string[],
): CoverageBaseline {
  return {
    commit,
    at: new Date(recorded).toISOString(),
    source: "utopia-mirror",
    ...(moved.length > 0 ? { movedFiles: moved } : {}),
  };
}

export class PgMirroredDocRecords implements MirroredDocRecords {
  constructor(
    private readonly pool: PgPool,
    private readonly reports: TestReportsRepository = new PgTestReports(pool),
    private readonly options: { indexEnabled?: boolean } = {},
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

  async indexedCoverage(
    repo: string,
    sourcePath: string,
    testPaths: readonly string[],
  ): Promise<ReadonlyMap<string, CoverageFileEntry> | null> {
    if (!this.options.indexEnabled) {
      return null;
    }

    if (testPaths.length === 0) {
      return new Map();
    }

    const rows = await this.pool
      .query<IndexedCoverageRow>(INDEXED_COVERAGE_SQL, [
        repo,
        sourcePath,
        testPaths.map((path) => `test:${path}`),
      ])
      .then(({ rows }) => rows, fallbackForMissingIndex);

    return rows ? new Map(rows.map(indexedCoverageEntry)) : null;
  }

  /** Impossible states are logged with the repo's name, once per read, and read as all statements. */
  async edgeStates(repo: string): Promise<EdgeStates> {
    const { rows } = await this.pool.query<{ states: unknown }>(
      EDGE_STATES_SQL,
      [repo],
    );

    return edgeStatesOf(rows.at(0)?.states, (problem) =>
      console.warn(
        `[utopia-edges] ${repo}: edge_relations read as all statements: ${problem}`,
      ),
    );
  }

  async coverageBaseline(repo: string): Promise<CoverageBaseline> {
    const { rows } = await this.pool.query<{
      commit_sha: string;
      updated_at: Date;
      moved: string[] | null;
    }>(COVERAGE_BASELINE_SQL, [
      repo,
      MIRRORED_COVERAGE_KIND,
      MIRRORED_COVERAGE_BEGAN_KIND,
    ]);
    const row = rows.at(0);

    return row
      ? baselineOf(row.commit_sha, row.updated_at, row.moved ?? [])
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
