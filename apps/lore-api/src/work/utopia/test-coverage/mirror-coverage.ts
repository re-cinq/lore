// The ingest-side door for test runs and source files: a default-branch test report and a code delta are pushed to the repo's `test-coverage` Utopia source when its knowledge base can be had, a failed item failing the ingest so it is logged and counted.

import type {
  CodeSpan,
  TestReportInput,
} from "@re-cinq/lore-shared/utopia/test-report-statements.js";
import {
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
import { utopiaConfigured } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import { projectFor } from "../../../outbound/project-boot.js";
import { kindMirrorDeps, sweepKindSource } from "../kind-source.js";
import {
  pushedItemsFor,
  savePushedItems,
} from "../../../outbound/utopia/pushed-items.js";
import { settled } from "../repo-mirror.js";

/** A test report as the delta route received it, and the commit it ran at, where its covered files are read when no graph holds their definitions. Its items name no commit, so an unchanged test re-pushes byte for byte. */
export interface MirroredReport {
  report: unknown;
  commit: string;
}

/** A code delta's files as the delta route received them. */
export type MirroredCode = Omit<CodeDeltaInput, "repo">;

export async function mirrorReportFor(
  repo: string,
  { report, commit }: MirroredReport,
): Promise<void> {
  const run = { repo, ...reportRuns(report) };
  const deps = run.tests.length > 0 ? await coverageDepsFor(repo) : null;

  if (deps) {
    const definitions = await coveredDefinitions(repo, commit, run.results);

    settled(
      await mirrorTestReport(
        { ...deps, ...ledgerUpkeep(repo) },
        { ...run, definitions },
      ),
    );
  }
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

/** The ids last pushed per test or source file, and the sweep that deletes what a tombstone only marked. */
function ledgerUpkeep(repo: string) {
  const pool = getPool();

  return {
    ledger: {
      pushedFor: (key: string) => pushedItemsFor(pool, repo, key),
      record: (key: string, externalIds: string[]) =>
        savePushedItems(pool, repo, key, externalIds),
    },
    sweepMissing: () => sweepKindSource(pool, repo, "test-coverage"),
  };
}

export async function unmirrorTestFilesFor(
  repo: string,
  paths: string[],
): Promise<void> {
  const deps = await coverageDepsFor(repo);

  if (deps) {
    settled(
      await tombstoneTestFiles({ ...deps, ...ledgerUpkeep(repo) }, paths),
    );
  }
}

export async function mirrorCodeFor(
  repo: string,
  code: MirroredCode,
): Promise<void> {
  const deps = await coverageDepsFor(repo);

  if (deps) {
    settled(
      await mirrorCodeFiles(
        { ...deps, ...ledgerUpkeep(repo) },
        { repo, ...code },
      ),
    );
  }
}

export async function unmirrorCodeFor(
  repo: string,
  paths: string[],
): Promise<void> {
  const deps = await coverageDepsFor(repo);

  if (deps) {
    settled(
      await tombstoneCodeFiles({ ...deps, ...ledgerUpkeep(repo) }, paths),
    );
  }
}

function coverageDepsFor(repo: string) {
  return utopiaConfigured()
    ? kindMirrorDeps(getPool(), repo, "test-coverage")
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
