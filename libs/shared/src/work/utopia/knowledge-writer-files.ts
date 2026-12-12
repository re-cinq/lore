// The source and test files of a knowledge layer's write or removal over Utopia (specs/utopia-graph-mirror FR21.18): each file mirrored or tombstoned on its own, so one file failing, a ledger that cannot be read included, never stops the next, and the statements source swept once after all of them, a sweep that fails recorded as owed once and naming every file of the turn failed.

import {
  testReportFiles,
  type TestFileItems,
} from "../../domain/utopia/test-coverage/test-report-statements.js";
import type {
  KnowledgeCodeFile,
  KnowledgeTestReport,
} from "../../domain/knowledge-items.js";
import { mirrorFailure, type KeyedOutcome } from "./push-items.js";
import { settled } from "./knowledge-writer-outcomes.js";
import {
  mirrorParsedCodeFiles,
  tombstoneCodeFilesByKey,
} from "./test-coverage/mirror-code.js";
import {
  mirrorTestFilesByKey,
  tombstoneTestFilesByKey,
  type TestReportMirrorDeps,
} from "./test-coverage/mirror-test-report.js";

/** One file's write or removal, under its key, through the deps and to the repository it is given. */
export interface FileRun {
  key: string;
  run(deps: TestReportMirrorDeps, repo: string): Promise<KeyedOutcome[]>;
}

/** Where a turn's files go: the statements source with its ledger and the repository, found per file so a scope that has none names each file failed, and the one sweep after them. */
export interface FileTargets {
  deps(): TestReportMirrorDeps;
  repo(): string;
  sweep(): Promise<void>;
}

/** Each file in turn, its own failure kept to its key; the sweep any of them asked for runs once, after the last. */
export async function filesSettled(
  targets: FileTargets,
  files: readonly FileRun[],
): Promise<KeyedOutcome[]> {
  const asked = { sweep: false };
  const keyed: KeyedOutcome[] = [];

  for (const file of files) {
    keyed.push(
      ...(await settled([file.key], () =>
        file.run(
          { ...targets.deps(), sweepMissing: askSweep(asked) },
          targets.repo(),
        ),
      )),
    );
  }

  return asked.sweep ? sweptAfter(targets, keyed) : keyed;
}

function askSweep(asked: { sweep: boolean }): () => Promise<void> {
  return async () => {
    asked.sweep = true;
  };
}

/** A sweep that fails names failed every run that had landed, each under its own key; a run that already failed keeps its own reason. */
async function sweptAfter(
  targets: FileTargets,
  keyed: KeyedOutcome[],
): Promise<KeyedOutcome[]> {
  try {
    await targets.sweep();

    return keyed;
  } catch (error) {
    return (await Promise.all(keyed.map((one) => unswept(one, error)))).flat();
  }
}

function unswept(one: KeyedOutcome, error: unknown): Promise<KeyedOutcome[]> {
  return mirrorFailure(one.outcome) !== null
    ? Promise.resolve([one])
    : settled([one.key], () => Promise.reject(error));
}

export function codeFileWrite(file: KnowledgeCodeFile): FileRun {
  return {
    key: `code:${file.path}`,
    run: (deps, repo) => mirrorParsedCodeFiles(deps, repo, [file]),
  };
}

/** A report's test files, one run each under the keys `keys` names; the report's items are built once, by the first run, as the mirror builds them once, with its relations where the deps' edge phases put them, as the report mirror builds them. */
export function testFileWrites(
  report: KnowledgeTestReport,
  keys: readonly string[],
): FileRun[] {
  const built: { files?: TestFileItems[] } = {};
  const filesOf = (repo: string, deps: TestReportMirrorDeps) =>
    (built.files ??= testReportFiles(
      { repo, ...report },
      { phases: deps.edges?.phases, limits: deps.edges?.limits },
    ));

  return keys.map((key) => ({
    key,
    run: (deps, repo) =>
      mirrorTestFilesByKey(
        deps,
        filesOf(repo, deps).filter((file) => file.key === key),
      ),
  }));
}

export function codeFileRemoval(path: string): FileRun {
  return {
    key: `code:${path}`,
    run: (deps) => tombstoneCodeFilesByKey(deps, [path]),
  };
}

export function testFileRemoval(path: string): FileRun {
  return {
    key: `test:${path}`,
    run: (deps) => tombstoneTestFilesByKey(deps, [path]),
  };
}
