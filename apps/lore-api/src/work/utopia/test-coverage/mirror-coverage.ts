// The ingest-side door for test runs and source files: a default-branch test report and a code delta are pushed to the repo's `test-coverage` Utopia source when its knowledge base can be had, a failed item failing the ingest so it is logged and counted.

import type { TestReportInput } from "@re-cinq/lore-shared/utopia/test-report-statements.js";
import type { CodeSpan } from "@re-cinq/lore-shared/code-span.js";
import {
  anchoredSpecsIn,
  mirrorTestReport,
  tombstoneTestFiles,
} from "@re-cinq/lore-shared/utopia/mirror-test-report.js";
import { sourceDefinitionsOf } from "@re-cinq/lore-shared/utopia/mirror-code.js";
import { codeDefinitionsOf, createDgraphClient } from "@re-cinq/lore-shared";
import { getPool } from "@re-cinq/lore-server-core/platform/db.js";
import type { Pool } from "pg";
import { utopiaConfigured } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import { projectFor } from "../../../outbound/project-boot.js";
import { coverageMirrorDeps, sweepKindSource } from "../kind-source.js";
import {
  oweSweep,
  recordOwedSweep,
} from "../../../outbound/utopia/pushed-items.js";
import { settled } from "../repo-mirror.js";
import { owedAgain } from "./part-retry.js";
import { utopiaRepoName } from "../../../outbound/utopia/utopia-repo-name.js";
import { coverageWriteLedger } from "./coverage-write-ledger.js";
import { NO_FENCE, watchedFence, type Fence } from "./part-lease.js";
import {
  coverageLedger,
  type CoverageLedger,
} from "../../../outbound/utopia/coverage-baseline.js";

/** A test report as the delta route received it, and the commit it ran at, where its covered files are read when no graph holds their definitions. Its items name no commit, so an unchanged test re-pushes byte for byte. A report too large for one request arrives in parts; absent means the whole report. */
export interface MirroredReport {
  report: unknown;
  commit: string;
  part?: ReportPart;
  /** The upload CI sent the report in; absent from a runner that predates it. The ledger names the report by commit and upload. */
  upload?: string;
  /** When CI sent the part, on the mirror clock: a part still failing a day later is given up. */
  arrivedAt?: number;
  /** Passed before each write to Utopia and to the coverage ledger; throws once another worker holds the part (see {@link Fence}). */
  fence?: Fence;
}

/** Which part of a report this is, 1-based. */
export interface ReportPart {
  seq: number;
  total: number;
}

const WHOLE: ReportPart = { seq: 1, total: 1 };

/** The time the mirror reads, swapped for a fixed one in tests. */
export interface MirrorClock {
  now(): number;
}

const REAL_CLOCK: MirrorClock = { now: () => Date.now() };

/** Pushes one part of a report, and keeps the mirror's coverage commit honest across its parts (see {@link coverageLedger}). A part that no longer belongs to the report the ledger records, as another report began or a part before it was lost, is not pushed and withdraws its report. A part that failed for a reason that passes leaves the report's state in place and throws: it stays owed and is sent again (see {@link owedAgain}); any other failure withdraws the report. */
export async function mirrorReportFor(
  repo: string,
  mirrored: MirroredReport,
  clock: MirrorClock = REAL_CLOCK,
): Promise<void> {
  if (utopiaConfigured() && !namesNoTest(mirrored)) {
    await mirrorPart(repo, mirrored, clock);
  }
}

/** A whole report that names no test, as CI sends when a change affects no test file: it pushes nothing, so the mirror holds what it held and the report leaves the ledger alone. Beginning it would withdraw the published commit, which only a part that covered lines publishes again, and would hold back the parts of a report still being sent. Dgraph's stamp stays as well: a report with no result writes no coverage record, and only a record stamps it. */
function namesNoTest({ report, part = WHOLE }: MirroredReport): boolean {
  return part.total === 1 && reportRuns(report).tests.length === 0;
}

async function mirrorPart(
  repo: string,
  mirrored: MirroredReport,
  clock: MirrorClock,
): Promise<void> {
  const { commit, part = WHOLE, upload, fence: given } = mirrored;
  const ledger = coverageLedger(getPool(), repo, commit, { upload });
  const fence = watchedFence(given ?? NO_FENCE);
  const named = await utopiaRepoName(getPool(), repo);

  await fence();

  if (await ledger.mayPush(part.seq)) {
    await pushPart(repo, mirrored, { ledger, fence, clock, named });

    return;
  }
  await heldBack(ledger, fence);
  console.warn(
    `[utopia-mirror] ${repo} test report at ${commit} part ${part.seq}/${part.total}: held back, it does not follow its report's last part or another report began`,
  );
}

/** What a part's push writes through: its report's ledger, the fence of its lease, the mirror's clock and the repo's name as Lore holds it, read before the fence's last check so no await lies between that check and the ledger's first write. */
interface PartSend {
  ledger: CoverageLedger;
  fence: Fence;
  clock: MirrorClock;
  named: string;
}

/** Begins the report on its part 1, pushes the part and records it in the ledger. Its items are named with the repo's name as Lore holds it; the ledger, the stored report and the code graph are read by the name the report came with. */
async function pushPart(
  repo: string,
  { report, commit, part = WHOLE, arrivedAt }: MirroredReport,
  { ledger, fence, clock, named }: PartSend,
): Promise<void> {
  const run = { repo: named, ...reportRuns(report) };
  const arrived = arrivedAt ?? clock.now();

  await (part.seq === 1 ? ledger.begin(arrivedAt) : Promise.resolve());
  await pushedOrForgotten(
    ledger,
    () => pushRun(repo, commit, run, { report, fence }),
    (failure) => owedAgain(failure, arrived, clock.now()),
    fence,
  );
  await fence();
  await partPushed(ledger, run.results, part);
}

/** A part held back before its push: one whose report was overtaken leaves the newer report's state alone, as nothing of it was pushed; one that follows no part pushed whole withdraws its own report, as a part before it was lost. */
async function heldBack(ledger: CoverageLedger, fence: Fence): Promise<void> {
  await fence();

  if (!(await ledger.overtaken())) {
    await ledger.forget();
  }
}

async function partPushed(
  ledger: CoverageLedger,
  results: TestReportInput["results"],
  part: ReportPart,
): Promise<void> {
  if (!(await ledger.partInOrder(part.seq))) {
    await ledger.forget();

    return;
  }

  if (coversLines(results)) {
    await ledger.covered();
  }

  if (part.seq === part.total) {
    await ledger.finish();
  }
}

/** A failed push may have landed some items; it withdraws the report unless the part is still owed, whose next send lands them all, or another worker holds it now, whose send decides: the fence throws before anything is withdrawn, and a fence that failed during the push throws its own failure again, which a push only names as text. */
async function pushedOrForgotten(
  ledger: CoverageLedger,
  push: () => Promise<void>,
  stillOwed: (failure: unknown) => boolean,
  fence: Fence,
): Promise<void> {
  try {
    await push();
  } catch (failure) {
    await fence();

    if (!stillOwed(failure)) {
      await ledger.forget();
    }
    throw failure;
  }
}

/** The report's anchors are named in the specs at the commit it ran at, where they were counted. */
async function pushRun(
  repo: string,
  commit: string,
  run: Pick<TestReportInput, "repo" | "tests" | "results">,
  { report, fence }: { report: unknown; fence: Fence },
): Promise<void> {
  const deps = run.tests.length > 0 ? await coverageDepsFor(repo) : null;

  if (deps) {
    const definitions = await coveredDefinitions(repo, commit, run.results);
    const specs = await specsOf(repo, report, run.tests);

    settled(
      await mirrorTestReport(reportUpkeep(repo, deps, fence), {
        ...run,
        definitions,
        specs,
      }),
    );
  }
}

/** A report's sweep is not run per part: it is recorded as owed, before the ledger drops the ids it tombstoned, and the worker runs it once the repo owes no part, before the report is published (see {@link coverageLedger}'s `finish`). A sweep under a busy Utopia can take minutes, and a report has hundreds of parts. Each item's push, its second push included, passes the fence first. */
function reportUpkeep(
  repo: string,
  deps: NonNullable<Awaited<ReturnType<typeof coverageDepsFor>>>,
  fence: Fence,
  pool: Pool = getPool(),
) {
  return {
    ...deps,
    ledger: coverageWriteLedger(repo, pool, fence),
    sweepMissing: async () => {
      await fence();
      await recordOwedSweep(pool, repo);
    },
  };
}

async function specsOf(
  repo: string,
  report: unknown,
  tests: TestReportInput["tests"],
): Promise<Map<string, string>> {
  const { repo: files } = await projectFor(repo);

  return anchoredSpecsIn(files, reportRunCommitOf(report), tests);
}

const SHA = /^[0-9a-f]{7,40}$/;

/** The commit the report says it ran at, which can differ from the delta's when the report carries no execution evidence; null unless it is a commit SHA, so nothing is read at a branch or tag that moves. */
export function reportRunCommitOf(report: unknown): string | null {
  const named = (report as { commit?: unknown } | null | undefined)?.commit;

  return typeof named === "string" && SHA.test(named) ? named : null;
}

function coversLines(results: TestReportInput["results"]): boolean {
  return results.some((result) => (result.covered ?? []).length > 0);
}

/** The definitions of every file the report covers, which name its covered lines: the graph's when there is one, else each file's own, parsed at the report's commit. */
async function coveredDefinitions(
  repo: string,
  commit: string,
  results: TestReportInput["results"],
): Promise<NonNullable<TestReportInput["definitions"]>> {
  const dgraph = createDgraphClient();
  const paths = [
    ...new Set(
      results.flatMap((result) =>
        (result.covered ?? []).map((chunk) => chunk.file),
      ),
    ),
  ];

  if (dgraph) {
    return codeDefinitionsOf(dgraph, repo, paths);
  }

  return paths.length > 0 ? definitionsAt(repo, commit, paths) : new Map();
}

async function definitionsAt(
  repo: string,
  commit: string,
  paths: string[],
): Promise<Map<string, CodeSpan[]>> {
  const { repo: files } = await projectFor(repo);

  return sourceDefinitionsOf((path) => files.read(path, commit), paths);
}

/** The ids last pushed per test or source file, the sweep that deletes what a tombstone only marked, and where a failed one is recorded as owed. */
export function ledgerUpkeep(repo: string, pool: Pool = getPool()) {
  return {
    ledger: coverageWriteLedger(repo, pool),
    sweepMissing: () => sweepKindSource(pool, repo, "test-coverage"),
    owedSweep: { owe: () => oweSweep(pool, repo) },
  };
}

/** The test and source files' tombstones and pushes take the process's pool unless a caller that holds its own, such as the backfill route, passes it. */
export async function unmirrorTestFilesFor(
  repo: string,
  paths: string[],
  pool: Pool = getPool(),
): Promise<void> {
  const deps = await coverageDepsFor(repo, pool);

  if (deps) {
    settled(
      await tombstoneTestFiles({ ...deps, ...ledgerUpkeep(repo, pool) }, paths),
    );
  }
}

/** A test-report part's tombstones of its test files, as the coverage mirror worker sends them: the sweep is recorded as owed before a file's ids leave the ledger and paid by the worker, as a report's is, so a worker that stops between the two still sweeps; an item Utopia did not take is recorded as pending in the ledger, which a later prune or deletion of the path sends again, and fails nothing. A ledger read or write that fails throws, so the part stays owed. */
export async function tombstoneOwedTestFiles(
  repo: string,
  paths: string[],
  pool: Pool = getPool(),
): Promise<void> {
  const deps = await coverageDepsFor(repo, pool);

  if (deps) {
    await tombstoneTestFiles(
      {
        ...deps,
        ...ledgerUpkeep(repo, pool),
        ledger: coverageWriteLedger(repo, pool, NO_FENCE),
        sweepMissing: () => recordOwedSweep(pool, repo),
      },
      paths,
    );
  }
}

export function coverageDepsFor(repo: string, pool: Pool = getPool()) {
  return utopiaConfigured()
    ? coverageMirrorDeps(pool, repo)
    : Promise.resolve(null);
}

/** The descriptors and results of a report the route took as unknown; a report missing either list mirrors without it. */
function reportRuns(
  report: unknown,
): Pick<TestReportInput, "tests" | "results"> {
  const { tests, results } = (report ?? {}) as Record<string, unknown>;

  return {
    tests: Array.isArray(tests) ? tests : [],
    results: Array.isArray(results) ? results : [],
  };
}
