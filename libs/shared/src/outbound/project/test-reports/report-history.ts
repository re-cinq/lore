import type { ReportedTest, TestReportRow } from "./test-reports-port.js";

interface CarriedTest {
  test: ReportedTest;
  outcome: boolean;
}

/** What a report carries over into a later one: its tests and their outcomes. */
export type ReportRun = Pick<TestReportRow, "tests" | "outcomes">;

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

/** One file's tests in a report and their outcomes, nothing else of that report: a later report may have run its other files since. */
export function fileRunOf(row: ReportRun, file: string): ReportRun {
  const tests = row.tests.filter((test) => test.file === file);

  return {
    tests,
    outcomes: Object.fromEntries(
      tests
        .filter((test) => test.id in row.outcomes)
        .map((test) => [test.id, row.outcomes[test.id]]),
    ),
  };
}
