import { parseTestDescriptors } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { isFullCommitSha } from "@re-cinq/lore-shared/utopia/test-report-statements.js";
import type { Pool } from "pg";
import { saveTestReportRow } from "./test-report-row.js";

interface ReportEnvelope {
  kind: string;
  commit: string;
  report?: unknown;
}

interface EvidenceReport {
  commit?: string;
  branch?: string;
  tests?: unknown;
  results?: Array<{ id: string; passed: boolean }>;
}

type ReportedTests = ReturnType<typeof parseTestDescriptors>;

const parsedByReport = new WeakMap<object, ReportedTests>();

/** A report whose `results` CI sent as `null`, as its client does for a chunk of one test file without results, reads as one with none: every step after the route iterates the list. Anything that is not a report object is left for {@link assertReportIdentity} to refuse. */
export function withListedResults(report: unknown): unknown {
  const isReport =
    typeof report === "object" && report !== null && !Array.isArray(report);

  if (!isReport || (report as EvidenceReport).results != null) {
    return report;
  }

  return { ...report, results: [] };
}

export function assertReportIdentity(body: ReportEnvelope): void {
  if (body.kind !== "test-report" || body.report === undefined) {
    return;
  }
  assertReportObject(body.report);
  const report = body.report as EvidenceReport;
  const tests = reportedTests(report);
  const enriched = tests.some((test) => test.execution);

  enforceTrue(
    !enriched || report.commit === body.commit,
    apiError(400),
    "execution evidence must name the envelope commit",
  );
  assertCompleteFiles(tests);
}

/** A test-report delta may leave `report` out, as a deletion-only delta does; one it names must be a report object, so `null`, a string or an array is refused before anything is written. */
function assertReportObject(report: unknown): void {
  enforceTrue(
    typeof report === "object" && report !== null && !Array.isArray(report),
    apiError(400),
    "report must be a test report object when present",
  );
}

/** A chunk can carry thousands of descriptors; the identity check and the save share one parse of them. */
function reportedTests(report: EvidenceReport): ReportedTests {
  const cached = parsedByReport.get(report);

  if (cached) {
    return cached;
  }
  const raw = report.tests;

  enforceTrue(
    Array.isArray(raw),
    apiError(400),
    "report.tests must be an array of test descriptors",
  );
  const parsed = parseTestDescriptors(raw);

  parsedByReport.set(report, parsed);

  return parsed;
}

function assertCompleteFiles(tests: ReportedTests): void {
  const counts = new Map<string, number>();

  for (const test of tests) {
    counts.set(test.file, (counts.get(test.file) ?? 0) + 1);
  }
  const complete = tests.every((test) => {
    const count = test.execution?.fileCaseCount;

    return count === undefined || count === counts.get(test.file);
  });

  enforceTrue(
    complete,
    apiError(400),
    "execution snapshots must contain every case of each reported file",
  );
}

export async function saveReportEvidence(
  pool: Pool,
  repo: string,
  body: ReportEnvelope,
): Promise<void> {
  const report = body.report as EvidenceReport | undefined;

  if (body.kind !== "test-report" || !report?.branch) {
    return;
  }
  const tests = reportedTests(report);

  await saveTestReportRow(pool, {
    repo,
    commit: body.commit,
    branch: report.branch,
    tests,
    outcomes: outcomesOf(report),
    ranAt: ranAtOf(report, tests),
  });
}

function outcomesOf(report: EvidenceReport): Record<string, boolean> {
  return Object.fromEntries(
    (report.results ?? []).map((result) => [result.id, result.passed]),
  );
}

/** Each test file of the part under the commit the part says it ran at, where the push reads its anchors: a full commit id, else null, so its anchors link nothing there either. */
function ranAtOf(
  report: EvidenceReport,
  tests: ReportedTests,
): Record<string, string | null> {
  const named = report.commit;
  const ranAt =
    typeof named === "string" && isFullCommitSha(named) ? named : null;

  return Object.fromEntries(tests.map((test) => [test.file, ranAt]));
}
