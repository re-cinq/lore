// Mirrors a repo's source files and tests into its Utopia knowledge base for a repo whose `code:` and `test:` items exist only since its last CI delta: every source file on the default branch's head and every test of the branch's latest report whose file the head still holds, each one the ledger holds nothing for. A file the ledger holds was pushed by CI, its tests with their covered definitions, and is left as it is.

import {
  errorMessage,
  mapWithLimit,
  type TestDescriptor,
} from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  mirrorFailure,
  type MirrorOutcome,
} from "@re-cinq/lore-shared/utopia/push-items.js";
import type {
  CoverageBackfillCounts,
  UtopiaCoverageBackfillSummary,
} from "@re-cinq/lore-shared/utopia/coverage-backfill-summary.js";
import type { BackfillFiles } from "../docs/backfill-docs.js";
import { INGEST_MANIFEST_PATH } from "../docs/ingested-docs.js";
import { codeFilesToMirror } from "./coverage-files.js";

/** The default branch's latest test report as `pipeline.test_reports` keeps it, completed with the files earlier reports ran. */
export interface ReportedRun {
  commit: string;
  tests: TestDescriptor[];
  outcomes: Readonly<Record<string, boolean>>;
  /** The test files the report at `commit` ran itself; the others' tests are carried from earlier reports, their anchors counted in those reports' specs. */
  ownFiles: ReadonlySet<string>;
  /** The commit the report ran at, where its own tests' anchors were counted; null when the report carried no execution evidence, since then only the delta's commit is stored, which can be another, and its anchors are dropped. */
  anchoredAt: string | null;
}

/** The stored commit of a report whose own tests carry execution evidence, which the ingest holds to the commit the report ran at; null for one without, whose stored commit is the delta's and can be another. */
export function anchoringCommitOf(
  commit: string,
  ownTests: readonly TestDescriptor[],
): string | null {
  return ownTests.some((test) => test.execution !== undefined) ? commit : null;
}

export interface CoverageBackfillDeps {
  files: BackfillFiles;
  /** Whether the ledger holds items for a `code:<path>` or `test:<path>` key. */
  mirrored(key: string): Promise<boolean>;
  mirrorCode(file: { path: string; content: string }): Promise<MirrorOutcome>;
  /** The tests' `path#ordinal` anchors name statements of the specs at `anchoredAt`; tests pushed with no anchoring commit carry no anchors. */
  mirrorTests(run: {
    anchoredAt: string | null;
    tests: TestDescriptor[];
    results: Array<{ id: string; passed: boolean; covered: null }>;
  }): Promise<MirrorOutcome>;
  latestRun(branch: string): Promise<ReportedRun | null>;
}

const CONCURRENCY = 2;
const NONE: CoverageBackfillCounts = {
  files: 0,
  skipped: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
};

export async function backfillCoverage(
  deps: CoverageBackfillDeps,
): Promise<UtopiaCoverageBackfillSummary> {
  const branch = await deps.files.defaultBranch();
  const commit = await deps.files.headSha(branch);
  const tree = await deps.files.tree(commit);
  const code = await backfillCode(deps, commit, tree);
  const run = await deps.latestRun(branch);
  const tests = run ? await backfillTests(deps, run, tree) : NO_TESTS;

  return {
    commit,
    report_commit: run?.commit ?? null,
    code: code.counts,
    tests: tests.counts,
    failed: [...code.failed, ...tests.failed],
  };
}

interface KindResult {
  counts: CoverageBackfillCounts;
  failed: string[];
}

const NO_TESTS: KindResult = { counts: NONE, failed: [] };

async function backfillCode(
  deps: CoverageBackfillDeps,
  commit: string,
  tree: string[],
): Promise<KindResult> {
  const manifest = await deps.files.read(INGEST_MANIFEST_PATH, commit);
  const paths = codeFilesToMirror(tree, manifest);
  const unheld = await unmirrored(deps, paths, "code");
  const outcomes = await mapWithLimit(unheld, CONCURRENCY, (path) =>
    backfillCodeFile(deps, path, commit),
  );

  return {
    counts: countsOf(unheld.length, paths.length - unheld.length, outcomes),
    failed: outcomes.flatMap((outcome) => outcome.failed),
  };
}

/** One source file read at the head and mirrored, its failure named by its path. */
async function backfillCodeFile(
  deps: CoverageBackfillDeps,
  path: string,
  commit: string,
): Promise<MirrorOutcome> {
  try {
    const content = await deps.files.read(path, commit);

    enforceTrue(content !== null, Error, `not found at ${commit}`);
    const outcome = await deps.mirrorCode({ path, content });
    const failure = mirrorFailure(outcome);

    return { ...outcome, failed: failure ? [`${path}: ${failure}`] : [] };
  } catch (error) {
    return { ...NOTHING_PUSHED, failed: [`${path}: ${errorMessage(error)}`] };
  }
}

const NOTHING_PUSHED: MirrorOutcome = {
  items: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  failed: [],
};

/** The report's tests whose file the head holds and the ledger does not, pushed with their outcomes; the report keeps no covered lines, so they cover nothing until CI reports them again. */
async function backfillTests(
  deps: CoverageBackfillDeps,
  run: ReportedRun,
  tree: string[],
): Promise<KindResult> {
  const present = new Set(tree);
  const files = [...new Set(run.tests.map((test) => test.file))].filter(
    (file) => present.has(file),
  );
  const unheld = new Set(await unmirrored(deps, files, "test"));
  const outcome = await pushTests(deps, run, testsToPush(run, unheld));

  return {
    counts: countsOf(unheld.size, files.length - unheld.size, [outcome]),
    failed: outcome.failed,
  };
}

function pushTests(
  deps: CoverageBackfillDeps,
  run: ReportedRun,
  tests: TestDescriptor[],
): Promise<MirrorOutcome> {
  return tests.length === 0
    ? Promise.resolve(NOTHING_PUSHED)
    : deps.mirrorTests({
        anchoredAt: run.anchoredAt,
        tests,
        results: resultsOf(run, tests),
      });
}

/** The report's tests of the files to push, each without its anchors unless the report ran it at a commit it names. */
function testsToPush(
  run: ReportedRun,
  files: ReadonlySet<string>,
): TestDescriptor[] {
  const tests = run.tests.filter((test) => files.has(test.file));
  const anchored = (test: TestDescriptor) =>
    run.anchoredAt !== null && run.ownFiles.has(test.file);

  return tests.map((test) => (anchored(test) ? test : unanchored(test)));
}

/** A test without its anchors: they were counted in a commit's specs this backfill cannot name (an earlier report's, or a report that named no commit of its own), so read against another commit's they could name another statement. */
function unanchored(test: TestDescriptor): TestDescriptor {
  const { spec: _carried, ...rest } = test;

  return rest;
}

function resultsOf(run: ReportedRun, tests: TestDescriptor[]) {
  return tests.flatMap((test) =>
    test.id in run.outcomes
      ? [{ id: test.id, passed: run.outcomes[test.id], covered: null }]
      : [],
  );
}

/** The paths whose `<kind>:<path>` key the ledger holds nothing for. */
async function unmirrored(
  deps: CoverageBackfillDeps,
  paths: string[],
  kind: "code" | "test",
): Promise<string[]> {
  const held = await mapWithLimit(paths, 8, (path) =>
    deps.mirrored(`${kind}:${path}`),
  );

  return paths.filter((_, index) => !held[index]);
}

function countsOf(
  files: number,
  skipped: number,
  outcomes: MirrorOutcome[],
): CoverageBackfillCounts {
  const sum = (field: "created" | "updated" | "unchanged") =>
    outcomes.reduce((total, outcome) => total + outcome[field], 0);

  return {
    files,
    skipped,
    created: sum("created"),
    updated: sum("updated"),
    unchanged: sum("unchanged"),
  };
}
