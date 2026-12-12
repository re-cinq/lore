// The Utopia adapter of the knowledge layer's write side (specs/utopia-graph-mirror FR21.18): each of Lore's entries becomes today's pushes, its text to the api source of its kind and its statements to the statements source, through the same mirror functions the mirror calls, so what Utopia receives does not change. Utopia's sources, ledgers, item ids, fragments and tombstones stay in here.

import { enforceTrue } from "../../lib/enforce.js";
import {
  episodeDocument,
  memoryDocument,
} from "../../domain/utopia/memory/memory-documents.js";
import type {
  KnowledgeKind,
  KnowledgeScope,
} from "../../outbound/project/knowledge/knowledge-port.js";
import {
  entryKeys,
  memoryKey,
  removalKey,
  type KnowledgeEntry,
  type KnowledgeRemoval,
  type KnowledgeWriteOptions,
  type KnowledgeWriteOutcome,
  type KnowledgeWriter,
} from "../../outbound/project/knowledge/knowledge-write.js";
import {
  mirrorDocument,
  unmirrorDocument,
  type DocTargets,
  type OwedSweep,
  type PushedItemLedger,
} from "./docs/mirror-document.js";
import { mirrorCommit } from "./git-history/mirror-commits.js";
import { mirrorTagsAndReleases } from "./github/mirror-releases.js";
import type {
  ReleaseEntry,
  TagEntry,
  TrackedEntry,
} from "../../domain/github-entries.js";
import { mirrorTrackedEntry } from "./github/mirror-tracker.js";
import {
  type DocumentMirrorDeps,
  type KeyedOutcome,
  type MirrorDeps,
  type MirrorOutcome,
} from "./push-items.js";
import {
  fromKeyed,
  keyedAs,
  pushedAs,
  settled,
} from "./knowledge-writer-outcomes.js";
import { sweepOrOwe } from "./test-coverage/mirror-test-report.js";
import {
  codeFileRemoval,
  codeFileWrite,
  filesSettled,
  testFileRemoval,
  testFileWrites,
  type FileRun,
  type FileTargets,
} from "./knowledge-writer-files.js";
import type { EdgeWriterDeps } from "./edges/write-edge-sets.js";

/** The api sources that take whole text documents, one per kind of text. */
export type UtopiaTextSource =
  "docs" | "git-history" | "issues" | "pull-requests" | "releases";

/** Where one scope's pushes go. Each source is had on its first push, so a write with nothing to push makes none. */
export interface UtopiaWriteTargets {
  text(source: UtopiaTextSource): DocumentMirrorDeps;
  /** The `test-coverage` statements source, which every kind names its things in. */
  statements: MirrorDeps;
  /** The memory base's api source of memories or of episodes. */
  memory(kind: "memories" | "episodes"): DocumentMirrorDeps;
  /** The item ids last pushed under each of Lore's keys. */
  ledger: PushedItemLedger;
  /** Deletes what a tombstone only marked missing: `docs` clears the docs and statements sources, `coverage` the statements source. */
  sweep(kind: "docs" | "coverage"): Promise<void>;
  /** Where a sweep that failed is recorded as owed, so a backfill sweeps once more. */
  owedSweep?: OwedSweep;
  /** A linked test file at a commit, for a statement whose link names no title. */
  readTest?(path: string, commit: string): Promise<string | null>;
  /** Where test files' and documents' links go once a relation of theirs is moved to edges (re-cinq/utopia RC-055); absent while every link is a statement. */
  edges?: EdgeWriterDeps;
}

/** The knowledge layer's write side over Utopia, each scope's sources found by `targetsFor`. Entries are written one after the other; source and test files each on their own, after the rest, so the statements source is swept once. */
export function utopiaKnowledgeWriter(
  targetsFor: (scope: KnowledgeScope) => UtopiaWriteTargets,
): KnowledgeWriter {
  return {
    write: (scope, entries, options = {}) =>
      writeAll({ targets: targetsFor(scope), scope, options }, entries),
    remove: (scope, removals) =>
      removeAll({ targets: targetsFor(scope), scope, options: {} }, removals),
    sweep: (scope, kind) => sweepKind(targetsFor(scope), kind),
  };
}

/** One write or removal: where it goes, and how. */
interface Turn {
  targets: UtopiaWriteTargets;
  scope: KnowledgeScope;
  options: KnowledgeWriteOptions;
}

async function writeAll(
  turn: Turn,
  entries: readonly KnowledgeEntry[],
): Promise<KnowledgeWriteOutcome> {
  const keyed: KeyedOutcome[] = [];

  for (const entry of entries) {
    keyed.push(
      ...(await settled(entryKeys(entry), () => writeOne(turn, entry))),
    );
  }

  return fromKeyed([
    ...keyed,
    ...(await filesSettled(filesIn(turn), entries.flatMap(fileRunsOf))),
  ]);
}

/** A source file is one run, a test report one per test file. */
function fileRunsOf(entry: KnowledgeEntry): FileRun[] {
  if (entry.type === "code_file") {
    return [codeFileWrite(entry.file)];
  }

  return entry.type === "test_report"
    ? testFileWrites(entry.report, entryKeys(entry))
    : [];
}

function writeOne(turn: Turn, entry: KnowledgeEntry): Promise<KeyedOutcome[]> {
  const write = WRITES[entry.type] as (
    turn: Turn,
    entry: KnowledgeEntry,
  ) => Promise<KeyedOutcome[]>;

  return write(turn, entry);
}

type Writes = {
  [T in KnowledgeEntry["type"]]: (
    turn: Turn,
    entry: Extract<KnowledgeEntry, { type: T }>,
  ) => Promise<KeyedOutcome[]>;
};

/** How each type is pushed; source and test files wait for {@link fileRunsOf}. */
const WRITES: Writes = {
  document: (turn, { document }) =>
    keyedAs(
      `doc:${document.path}`,
      mirrorDocument(
        docTargetsIn(turn),
        { repo: repoOf(turn.scope), ...document },
        { skipMirroredStatements: turn.options.backfill === true },
      ),
    ),
  code_file: () => Promise.resolve([]),
  test_report: () => Promise.resolve([]),
  commit: (turn, { commit }) =>
    keyedAs(
      `commit:${commit.sha}`,
      mirrorCommit(textAnd(turn, "git-history"), repoOf(turn.scope), commit),
    ),
  tracked: (turn, { entry }) =>
    keyedAs(
      `${entry.kind}:${entry.number}`,
      mirrorTrackedEntry(
        textAnd(turn, TRACKED_SOURCES[entry.kind]),
        repoOf(turn.scope),
        entry,
      ),
    ),
  tag: (turn, { tag }) =>
    keyedAs(`tag:${tag.name}`, published(turn, { tags: [tag], releases: [] })),
  release: (turn, { release }) =>
    keyedAs(
      `release:${release.tag}`,
      published(turn, { tags: [], releases: [release] }),
    ),
  memory: (turn, { memory }) =>
    pushedAs(
      memoryKey(memory),
      turn.targets.memory("memories"),
      memoryDocument(memory),
    ),
  episode: (turn, { episode }) =>
    pushedAs(
      `episode:${episode.id}`,
      turn.targets.memory("episodes"),
      episodeDocument(episode),
    ),
};

const TRACKED_SOURCES = {
  issue: "issues",
  pull: "pull-requests",
} as const satisfies Record<TrackedEntry["kind"], UtopiaTextSource>;

function textAnd(turn: Turn, source: UtopiaTextSource) {
  return {
    text: turn.targets.text(source),
    statements: turn.targets.statements,
  };
}

function published(
  turn: Turn,
  entries: { tags: TagEntry[]; releases: ReleaseEntry[] },
): Promise<MirrorOutcome> {
  return mirrorTagsAndReleases(
    textAnd(turn, "releases"),
    repoOf(turn.scope),
    entries,
  );
}

async function removeAll(
  turn: Turn,
  removals: readonly KnowledgeRemoval[],
): Promise<KnowledgeWriteOutcome> {
  const keyed: KeyedOutcome[] = [];

  for (const removal of removals) {
    keyed.push(
      ...(await settled([removalKey(removal)], () => removeOne(turn, removal))),
    );
  }

  return fromKeyed([
    ...keyed,
    ...(await filesSettled(filesIn(turn), removals.flatMap(fileGone))),
  ]);
}

/** Source files, then test files, each tombstoned on its own and the statements source swept once after them. */
function fileGone(removal: KnowledgeRemoval): FileRun[] {
  if (removal.type === "code_file") {
    return [codeFileRemoval(removal.path)];
  }

  return removal.type === "test_file" ? [testFileRemoval(removal.path)] : [];
}

/** A document and a memory are removed one by one; source and test files after them, all but a memory from a repository's store. */
function removeOne(
  turn: Turn,
  removal: KnowledgeRemoval,
): Promise<KeyedOutcome[]> {
  if (removal.type === "memory") {
    return memoryGone(turn, removal);
  }

  return removal.type === "document"
    ? keyedAs(
        removalKey(removal),
        unmirrorDocument(docTargetsIn(turn), removal.path),
      )
    : Promise.resolve([]);
}

/** A memory gone is its document tombstoned, as a deleted memory is pushed today. */
function memoryGone(
  turn: Turn,
  memory: { agentId: string; key: string },
): Promise<KeyedOutcome[]> {
  return pushedAs(
    memoryKey(memory),
    turn.targets.memory("memories"),
    memoryDocument({ ...memory, value: "", createdAt: "", live: false }),
  );
}

/** Only documents and statements are tombstoned and swept; the other kinds' text is replaced in place and never marked missing. */
async function sweepKind(
  targets: UtopiaWriteTargets,
  kind: KnowledgeKind,
): Promise<void> {
  if (kind === "docs" || kind === "coverage") {
    await targets.sweep(kind);
  }
}

/** The statements source with its ledger, of a repository's store; the one sweep after the files is recorded as owed when it fails, once, as the coverage mirror records it, since the ledger already holds the new ids and a retry finds nothing to sweep. */
function filesIn(turn: Turn): FileTargets {
  const { targets } = turn;

  return {
    deps: () => ({
      ...targets.statements,
      ledger: targets.ledger,
      sweepMissing: () => targets.sweep("coverage"),
      ...(targets.edges ? { edges: targets.edges } : {}),
    }),
    repo: () => repoOf(turn.scope),
    sweep: () =>
      sweepOrOwe({
        sweepMissing: () => targets.sweep("coverage"),
        ...(targets.owedSweep ? { owedSweep: targets.owedSweep } : {}),
      }),
  };
}

/** The docs and statements sources of a repository's store, its ledger, and the sweep of both. */
function docTargetsIn(turn: Turn): DocTargets {
  repoOf(turn.scope);
  const { targets } = turn;

  return {
    text: targets.text("docs"),
    statements: {
      ...targets.statements,
      ...(targets.readTest ? { readTest: targets.readTest } : {}),
    },
    ledger: targets.ledger,
    sweepMissing: () => targets.sweep("docs"),
    ...(targets.owedSweep ? { owedSweep: targets.owedSweep } : {}),
    ...(targets.edges ? { edges: targets.edges } : {}),
  };
}

/** A repository's documents, files, history and issues live in its own store; the org's store keeps memories and episodes alone. */
function repoOf(scope: KnowledgeScope): string {
  enforceTrue(
    "repo" in scope,
    Error,
    "the org's store keeps only memories and episodes",
  );

  return (scope as { repo: string }).repo;
}
