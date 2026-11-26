import type { ReportedTest, TestReportRow } from "./test-reports-port.js";

interface CarriedTest {
  test: ReportedTest;
  outcome: boolean;
}

/** What a report carries over into a later one: its tests and their outcomes. */
export type ReportRun = Pick<TestReportRow, "tests" | "outcomes">;

/** A run with the commit its report was stored under. */
export type DatedRun = ReportRun & Pick<TestReportRow, "commit">;

/** A branch's newest report completed with earlier runs, and the commit each test file's anchors were counted at, by file: the commit the report the file's result came from was stored under, the newest such report for each file, named only when it is a commit SHA, as the push reads a report's anchors only at a SHA. A file not named has no such commit, and its anchors link nothing. */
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

/** A commit SHA, never a branch or tag that moves: the rule the push applies to a report's own commit. */
const COMMIT_SHA = /^[0-9a-f]{7,40}$/;

/** Each file under the commit of the first run that ran it, newest first, as {@link reportWithHistory} takes it; one pass over the runs' tests. */
function anchoredAtOf(runs: readonly DatedRun[]): Record<string, string> {
  const anchoredAt = new Map<string, string | null>();

  for (const run of runs) {
    const commit = COMMIT_SHA.test(run.commit) ? run.commit : null;

    run.tests.forEach((test) => {
      if (!anchoredAt.has(test.file)) {
        anchoredAt.set(test.file, commit);
      }
    });
  }

  return Object.fromEntries(
    [...anchoredAt].filter(
      (entry): entry is [string, string] => entry[1] !== null,
    ),
  );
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

/** One file's tests in a report and their outcomes, under the report's commit, nothing else of that report: a later report may have run its other files since. */
export function fileRunOf(row: DatedRun, file: string): DatedRun {
  const tests = row.tests.filter((test) => test.file === file);

  return {
    commit: row.commit,
    tests,
    outcomes: Object.fromEntries(
      tests
        .filter((test) => test.id in row.outcomes)
        .map((test) => [test.id, row.outcomes[test.id]]),
    ),
  };
}
