// The ingest-side door for test runs and source files: a default-branch test report and a code delta are pushed to the repo's `test-coverage` Utopia source when its knowledge base can be had, a failed item failing the ingest so it is logged and counted.

import type { TestReportInput } from "@re-cinq/lore-shared/utopia/test-report-statements.js";
import type { CodeSpan } from "@re-cinq/lore-shared/code-span.js";
import {
  anchoredSpecsIn,
  mirrorTestReport,
  tombstoneTestFiles,
} from "@re-cinq/lore-shared/utopia/mirror-test-report.js";
import {
  mirrorCodeFiles,
  sourceDefinitionsOf,
  tombstoneCodeFiles,
  type CodeDeltaInput,
} from "@re-cinq/lore-shared/utopia/mirror-code.js";
import { codeDefinitionsOf, createDgraphClient } from "@re-cinq/lore-shared";
import { getPool } from "@re-cinq/lore-server-core/platform/db.js";
import type { Pool } from "pg";
import { utopiaConfigured } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import { projectFor } from "../../../outbound/project-boot.js";
import { kindMirrorDeps, sweepKindSource } from "../kind-source.js";
import {
  oweSweep,
  pushedItemsFor,
  savePushedItems,
} from "../../../outbound/utopia/pushed-items.js";
import { settled } from "../repo-mirror.js";
import {
  pushedWithRetries,
  REAL_CLOCK,
  sendAgain,
  type PartRetryClock,
  type SendAgain,
} from "./part-retry.js";
import {
  coverageLedger,
  type CoverageLedger,
} from "../../../outbound/utopia/coverage-baseline.js";

/** A test report as the delta route received it, and the commit it ran at, where its covered files are read when no graph holds their definitions. Its items name no commit, so an unchanged test re-pushes byte for byte. A report too large for one request arrives in parts; absent means the whole report. */
export interface MirroredReport {
  report: unknown;
  commit: string;
  part?: ReportPart;
  /** When the part's request came, on the mirror clock: a part queued behind others counts its send-again window from then, not from when its mirror started. */
  arrivedAt?: number;
}

/** Which part of a report this is, 1-based. */
export interface ReportPart {
  seq: number;
  total: number;
}

const WHOLE: ReportPart = { seq: 1, total: 1 };

/** A code delta's files as the delta route received them. */
export type MirroredCode = Omit<CodeDeltaInput, "repo">;

/** Pushes one part of a report, and keeps the mirror's coverage commit honest across its parts (see {@link coverageLedger}). A part that failed for a reason that passes is sent again before the report is given up. */
export async function mirrorReportFor(
  repo: string,
  mirrored: MirroredReport,
  clock: PartRetryClock = REAL_CLOCK,
): Promise<void> {
  if (utopiaConfigured()) {
    await mirrorPart(repo, mirrored, clock);
  }
}

async function mirrorPart(
  repo: string,
  { report, commit, part = WHOLE, arrivedAt }: MirroredReport,
  clock: PartRetryClock,
): Promise<void> {
  const ledger = coverageLedger(getPool(), repo, commit);
  const run = { repo, ...reportRuns(report) };
  const sweep = owedSweep(repo);
  const overtaken = () => ledger.overtaken();

  await (part.seq === 1 ? ledger.begin() : Promise.resolve());
  await pushedOrForgotten(
    ledger,
    () => pushRun(repo, commit, run, { report, sweep }),
    sendAgain(`${repo} test report at ${commit}`, clock, overtaken, arrivedAt),
    () => sweep.payIfOwed(),
  );
  await partPushed(ledger, run.results, part);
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

/** A send after the first runs the sweep a failed one of this part left owed first: the ledger already holds the part's new ids then, so the send itself finds nothing to sweep, and the commit is published only once what was tombstoned is gone. */
async function pushedOrForgotten(
  ledger: CoverageLedger,
  push: () => Promise<void>,
  again: SendAgain,
  sweepOwed: () => Promise<void>,
): Promise<void> {
  const pushAgain = async () => {
    await sweepOwed();
    await push();
  };

  try {
    await pushedWithRetries(push, pushAgain, again);
  } catch (failure) {
    await ledger.forget();
    throw failure;
  }
}

/** The report's anchors are named in the specs at the commit it ran at, where they were counted. */
async function pushRun(
  repo: string,
  commit: string,
  run: Pick<TestReportInput, "repo" | "tests" | "results">,
  { report, sweep }: { report: unknown; sweep: OwedSweep },
): Promise<void> {
  const deps = run.tests.length > 0 ? await coverageDepsFor(repo) : null;

  if (deps) {
    const definitions = await coveredDefinitions(repo, commit, run.results);
    const specs = await specsOf(repo, report, run.tests);

    settled(
      await mirrorTestReport(reportUpkeep(repo, deps, sweep), {
        ...run,
        definitions,
        specs,
      }),
    );
  }
}

/** A report's sweep that fails is owed (see {@link owedSweep}). */
function reportUpkeep(
  repo: string,
  deps: NonNullable<Awaited<ReturnType<typeof coverageDepsFor>>>,
  sweep: OwedSweep,
) {
  return {
    ...deps,
    ...ledgerUpkeep(repo),
    sweepMissing: () => sweep.sweep(),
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
function ledgerUpkeep(repo: string, pool: Pool = getPool()) {
  return {
    ledger: {
      pushedFor: (key: string) => pushedItemsFor(pool, repo, key),
      record: (key: string, externalIds: string[]) =>
        savePushedItems(pool, repo, key, externalIds),
    },
    sweepMissing: () => sweepKindSource(pool, repo, "test-coverage"),
    owedSweep: { owe: () => oweSweep(pool, repo) },
  };
}

/** The test-coverage sweep of one part. One that fails is owed: kept here for the part's next send, which runs it before pushing again, since the ledger already holds the part's new ids and that send finds nothing to sweep itself; and recorded for a backfill, as a tombstone's is (`sweepOrOwe`), which a lost record leaves to this part alone. Only this source is swept again: a sweep of the docs source owed by another push stays the backfill's. */
interface OwedSweep {
  sweep(): Promise<void>;
  payIfOwed(): Promise<void>;
}

function owedSweep(repo: string, pool: Pool = getPool()): OwedSweep {
  let owed = false;
  const sweep = async () => {
    try {
      await sweepKindSource(pool, repo, "test-coverage");
      owed = false;
    } catch (failure) {
      owed = true;
      await oweSweep(pool, repo).catch(() => undefined);
      throw failure;
    }
  };

  return { sweep, payIfOwed: () => (owed ? sweep() : Promise.resolve()) };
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

export async function mirrorCodeFor(
  repo: string,
  code: MirroredCode,
  pool: Pool = getPool(),
): Promise<void> {
  const deps = await coverageDepsFor(repo, pool);

  if (deps) {
    settled(
      await mirrorCodeFiles(
        { ...deps, ...ledgerUpkeep(repo, pool) },
        { repo, ...code },
      ),
    );
  }
}

export async function unmirrorCodeFor(
  repo: string,
  paths: string[],
  pool: Pool = getPool(),
): Promise<void> {
  const deps = await coverageDepsFor(repo, pool);

  if (deps) {
    settled(
      await tombstoneCodeFiles({ ...deps, ...ledgerUpkeep(repo, pool) }, paths),
    );
  }
}

function coverageDepsFor(repo: string, pool: Pool = getPool()) {
  return utopiaConfigured()
    ? kindMirrorDeps(pool, repo, "test-coverage")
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
