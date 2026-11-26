import { isFullCommitSha } from "../../../domain/utopia/test-coverage/test-report-statements.js";
import type { ReportedTest, TestReportRow } from "./test-reports-port.js";

interface CarriedTest {
  test: ReportedTest;
  outcome: boolean;
}

/** What a report carries over into a later one: its tests and their outcomes. */
export type ReportRun = Pick<TestReportRow, "tests" | "outcomes">;

/** A run with the commit its report was stored under, and the commit each of its files ran at where the report names it. */
export type DatedRun = ReportRun & Pick<TestReportRow, "commit" | "ranAt">;

/** A branch's newest report completed with earlier runs, and the commit each test file's anchors were counted at, by file: the commit the report the file's result came from was stored under, the newest such report for each file, named only when it is a full commit id, as the push reads a report's anchors only at one (never at a branch or tag, nor a short hex that could name one). A file not named has no such commit, and its anchors link nothing. */
export interface EvidenceReport extends TestReportRow {
  anchoredAt: Readonly<Record<string, string>>;
}

/** {@link reportWithHistory} with the commit each file's anchors were counted at. */
export function evidenceWithHistory(
  head: TestReportRow,
  earlier: readonly DatedRun[],
): EvidenceReport {
  return {
    ...reportWithHistory(head, earlier),
    anchoredAt: anchoredAtOf([head, ...earlier]),
  };
}

/** Each file under the commit of the first run that ran it, newest first, as {@link reportWithHistory} takes it; one pass over the runs' tests. */
function anchoredAtOf(runs: readonly DatedRun[]): Record<string, string> {
  const anchoredAt = new Map<string, string | null>();

  for (const run of runs) {
    run.tests.forEach((test) => {
      if (!anchoredAt.has(test.file)) {
        anchoredAt.set(test.file, runCommitOf(run, test.file));
      }
    });
  }

  return Object.fromEntries(
    [...anchoredAt].filter(
      (entry): entry is [string, string] => entry[1] !== null,
    ),
  );
}

/** The commit a file of a run ran at, where its anchors were counted: the one the file's part of the report named (migration 0149), else the commit the report was stored under, as for a row written before the column; null unless it is a full commit id. */
function runCommitOf(
  run: Pick<DatedRun, "commit" | "ranAt">,
  file: string,
): string | null {
  const named =
    run.ranAt && Object.hasOwn(run.ranAt, file) ? run.ranAt[file] : run.commit;

  return named !== null && isFullCommitSha(named) ? named : null;
}

/** CI runs only the files a push affects, so a file the head row lacks was unaffected and its newest earlier result still stands; `earlier` is newest first. */
export function reportWithHistory(
  head: TestReportRow,
  earlier: readonly ReportRun[],
): TestReportRow {
  const taken = new Set(head.tests.map((test) => test.file));
  const carried = earlier.flatMap((row) => carriedFrom(row, taken));

  return {
    ...head,
    tests: [...head.tests, ...carried.map(({ test }) => test)],
    outcomes: {
      ...head.outcomes,
      ...Object.fromEntries(
        carried.map(({ test, outcome }) => [test.id, outcome]),
      ),
    },
  };
}

function carriedFrom(row: ReportRun, taken: Set<string>): CarriedTest[] {
  const fresh = row.tests.filter((test) => !taken.has(test.file));

  fresh.forEach((test) => taken.add(test.file));

  return fresh.map((test) => ({ test, outcome: row.outcomes[test.id] }));
}

/** The files none of the reports ran, which a fixed window of earlier reports leaves without a result. */
export function filesNoneRan(
  reports: readonly TestReportRow[],
  files: readonly string[],
): string[] {
  const ran = new Set(
    reports.flatMap((report) => report.tests.map((test) => test.file)),
  );

  return [...new Set(files)].filter((file) => !ran.has(file));
}

/** One file's tests in a report and their outcomes, under the report's commit and with the commit the file ran at, nothing else of that report: a later report may have run its other files since. */
export function fileRunOf(row: DatedRun, file: string): DatedRun {
  const tests = row.tests.filter((test) => test.file === file);

  return {
    commit: row.commit,
    ranAt: fileRanAt(row, file),
    tests,
    outcomes: Object.fromEntries(
      tests
        .filter((test) => test.id in row.outcomes)
        .map((test) => [test.id, row.outcomes[test.id]]),
    ),
  };
}

function fileRanAt(row: DatedRun, file: string): DatedRun["ranAt"] {
  return row.ranAt && Object.hasOwn(row.ranAt, file)
    ? { [file]: row.ranAt[file] }
    : null;
}

/** The reads {@link completedReportOf} needs of a store. */
export interface HistoryReads {
  forCommit(repo: string, commit: string): Promise<TestReportRow | null>;
  withHistory(head: TestReportRow): Promise<TestReportRow>;
}

/** A commit's report completed with the files earlier reports of its branch ran; null when CI never reported the commit. */
export async function completedReportOf(
  reports: HistoryReads,
  repo: string,
  commit: string,
): Promise<TestReportRow | null> {
  const head = await reports.forCommit(repo, commit);

  return head ? reports.withHistory(head) : null;
}
