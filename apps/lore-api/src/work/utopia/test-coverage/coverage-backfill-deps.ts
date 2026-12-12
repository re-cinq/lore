import {
  edgeSetsKeyOf,
  edgeSetsOpenKeyOf,
} from "@re-cinq/lore-shared/utopia/write-edge-sets.js";
// The GitHub reads, the ledger, the test report and the mirrors a repo's code and test backfill runs on, wired as an ingest wires them.

import { parseTestDescriptors } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { mirrorCodeFiles } from "@re-cinq/lore-shared/utopia/mirror-code.js";
import {
  anchoredSpecsIn,
  mirrorTestReport,
  type FilesAtRef,
} from "@re-cinq/lore-shared/utopia/mirror-test-report.js";
import type { MirrorOutcome } from "@re-cinq/lore-shared/utopia/push-items.js";
import type { TestReportInput } from "@re-cinq/lore-shared/utopia/test-report-statements.js";
import type { LedgeredMirrorDeps } from "@re-cinq/lore-shared/utopia/push-items.js";
import { PgTestReports } from "@re-cinq/lore-shared/project/test-reports/test-reports-pg.js";
import type { TestReportsRepository } from "@re-cinq/lore-shared/project/test-reports/test-reports-port.js";
import type { Pool } from "pg";
import { projectFor } from "../../../outbound/project-boot.js";
import { pushedItemsForPaths } from "../../../outbound/utopia/pushed-items.js";
import { coverageMirrorDeps } from "../kind-source.js";
import { repoKnowledgeBase } from "../repo-mirror.js";
import { ledgerUpkeep } from "./mirror-coverage.js";
import {
  ownFilesAnchoredAt,
  type CoverageBackfillDeps,
  type ReportedRun,
} from "./backfill-coverage.js";

/** Null when the repo has no knowledge base and the deployment cannot set one up. */
export async function coverageBackfillDepsFor(
  pool: Pool,
  repo: string,
): Promise<CoverageBackfillDeps | null> {
  if (!(await repoKnowledgeBase(pool, repo))) {
    return null;
  }
  const { repo: files } = await projectFor(repo);
  const reports = new PgTestReports(pool);

  return {
    files,
    // A test file whose links are all edges holds no item id; the keys of its edge sets say it was mirrored (specs/utopia-graph-mirror FR22.6).
    mirrored: (key) =>
      fileMirrored((paths) => pushedItemsForPaths(pool, repo, paths), key),
    ...coverageMirrors(pool, repo, files),
    latestRun: (branch) => latestRunOf(reports, repo, branch),
  };
}

/** Whether a backfill leaves a file as it is: the ledger holds its items, or, for a test file whose links are all edges and that pushes no item (specs/utopia-graph-mirror FR22.6), any set key, landed or open. A backfill rebuilds a test file from the report's outcomes without its covered lines, so writing it again would drop its covers; an open set is written again by the next report of the file, which has them. The rows are read in one statement, so a write landing in between cannot make both look empty. */
export async function fileMirrored(
  read: (paths: readonly string[]) => Promise<string[][]>,
  key: string,
): Promise<boolean> {
  const paths = key.startsWith("test:")
    ? [key, edgeSetsKeyOf(key), edgeSetsOpenKeyOf(key)]
    : [key];

  return (await read(paths)).some((ids) => ids.length > 0);
}

/** A source file and a run of tests, each pushed as an ingest pushes them. */
function coverageMirrors(
  pool: Pool,
  repo: string,
  files: FilesAtRef,
): Pick<CoverageBackfillDeps, "mirrorCode" | "mirrorTests"> {
  return {
    mirrorCode: (file) =>
      withMirror(pool, repo, (deps) =>
        mirrorCodeFiles(deps, { repo, files: [file] }),
      ),
    mirrorTests: (run) =>
      withMirror(pool, repo, async (deps) =>
        mirrorTestReport(deps, await reportAt(repo, files, run)),
      ),
  };
}

/** The run as a report of the repo, its anchors named in the specs at its commit. */
async function reportAt(
  repo: string,
  files: FilesAtRef,
  {
    anchoredAt,
    tests,
    results,
  }: Parameters<CoverageBackfillDeps["mirrorTests"]>[0],
): Promise<TestReportInput> {
  const specs = await anchoredSpecsIn(files, anchoredAt, tests);

  return { repo, tests, results, specs };
}

type CoverageDeps = NonNullable<Awaited<ReturnType<typeof coverageMirrorDeps>>>;

/** The repo's test-coverage source with the ledger and the sweep an ingest's mirror keeps, and the edge writer and phases an ingest's mirror has (specs/utopia-graph-mirror FR22): a backfill that built the items of a drained or moved relation as statements would put back what the switch-over took out. */
export async function withMirror(
  pool: Pool,
  repo: string,
  mirror: (deps: LedgeredMirrorDeps & CoverageDeps) => Promise<MirrorOutcome>,
  depsOf: typeof coverageMirrorDeps = coverageMirrorDeps,
): Promise<MirrorOutcome> {
  const deps = await depsOf(pool, repo);

  enforceTrue(deps, Error, `${repo} has no Utopia test-coverage source`);

  return mirror({
    ...deps,
    ...ledgerUpkeep(repo, pool),
  });
}

/** The branch's newest report, completed with the files earlier reports of the branch ran; its own tests, the commits they ran at and the rest of the row come from one read of it, so a part CI replaces meanwhile cannot mix two versions of the row. Its descriptors are read again, since the row keeps them as CI sent them. */
export async function latestRunOf(
  reports: Pick<TestReportsRepository, "latestForBranch" | "withHistory">,
  repo: string,
  branch: string,
): Promise<ReportedRun | null> {
  const latest = await reports.latestForBranch(repo, branch);

  if (!latest) {
    return null;
  }
  const report = await reports.withHistory(latest);

  return {
    commit: report.commit,
    tests: parseTestDescriptors(report.tests),
    outcomes: report.outcomes,
    anchoredAt: ownFilesAnchoredAt(latest, parseTestDescriptors(latest.tests)),
  };
}
