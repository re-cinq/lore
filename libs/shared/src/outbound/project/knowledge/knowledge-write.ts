/** The write side of a knowledge layer (specs/utopia-graph-mirror FR21.18): what Lore writes in its own shapes, under its own keys, and the rules that keep what a layer holds complete. */

import type {
  KnowledgeCodeFile,
  KnowledgeCommit,
  KnowledgeDocument,
  KnowledgeEpisode,
  KnowledgeMemory,
  KnowledgeTestReport,
} from "../../../domain/knowledge-items.js";
import type {
  ReleaseEntry,
  TagEntry,
  TrackedEntry,
} from "../../../domain/github-entries.js";
import type { KnowledgeKind, KnowledgeScope } from "./knowledge-port.js";

/** One thing Lore writes, under the key or keys {@link entryKeys} names. */
export type KnowledgeEntry =
  | { type: "document"; document: KnowledgeDocument }
  | { type: "code_file"; file: KnowledgeCodeFile }
  | { type: "test_report"; report: KnowledgeTestReport }
  | { type: "commit"; commit: KnowledgeCommit }
  | { type: "tracked"; entry: TrackedEntry }
  | { type: "tag"; tag: TagEntry }
  | { type: "release"; release: ReleaseEntry }
  | { type: "memory"; memory: KnowledgeMemory }
  | { type: "episode"; episode: KnowledgeEpisode };

/** One thing Lore takes out of a layer: a deleted document, source file or test file, or a memory gone. */
export type KnowledgeRemoval =
  | { type: "document"; path: string }
  | { type: "code_file"; path: string }
  | { type: "test_file"; path: string }
  | { type: "memory"; agentId: string; key: string };

export interface KnowledgeWriteOptions {
  /** A backfill's write: a document whose statements the layer already holds keeps them as written, since a real edit writes them through ingest. */
  backfill?: boolean;
}

/** Why one key did not land whole. */
export interface KnowledgeWriteFailure {
  key: string;
  reason: string;
}

/** What a write or a removal did, per key: the keys that landed whole, and each key that did not with its reason. One key failing never stops the others. */
export interface KnowledgeWriteOutcome {
  landed: string[];
  failed: KnowledgeWriteFailure[];
  /** What the layer counted of its own items, for the walks' summaries. */
  created: number;
  updated: number;
  unchanged: number;
}

/** The write side of a knowledge layer, idempotent by Lore's key, its store made on the first write of a kind; the completeness rules over it stay Lore's (specs/utopia-graph-mirror FR21.18 and its Rationale). */
export interface KnowledgeWriter {
  write(
    scope: KnowledgeScope,
    entries: readonly KnowledgeEntry[],
    options?: KnowledgeWriteOptions,
  ): Promise<KnowledgeWriteOutcome>;
  remove(
    scope: KnowledgeScope,
    removals: readonly KnowledgeRemoval[],
  ): Promise<KnowledgeWriteOutcome>;
  /** Clears what removals only marked gone; may be slow, and is safe to run again. A write or removal that marked something gone sweeps itself; a sweep that fails there is recorded as owed where the layer keeps that, and names its keys failed. */
  sweep(scope: KnowledgeScope, kind: KnowledgeKind): Promise<void>;
}

/** The kind an entry is kept under: a tag and a release are the repository's history, beside its commits. */
export function entryKind(
  entry: KnowledgeEntry | KnowledgeRemoval,
): KnowledgeKind {
  return ENTRY_KINDS[entry.type];
}

const ENTRY_KINDS: Record<
  KnowledgeEntry["type"] | KnowledgeRemoval["type"],
  KnowledgeKind
> = {
  document: "docs",
  code_file: "coverage",
  test_report: "coverage",
  test_file: "coverage",
  commit: "history",
  tag: "history",
  release: "history",
  tracked: "issues",
  memory: "memories",
  episode: "episodes",
};

/** Lore's keys of an entry: a test report has one per test file, every other entry one. */
export function entryKeys(entry: KnowledgeEntry): string[] {
  const keysOf = ENTRY_KEYS[entry.type] as (one: KnowledgeEntry) => string[];

  return keysOf(entry);
}

type KeysOf = {
  [T in KnowledgeEntry["type"]]: (
    entry: Extract<KnowledgeEntry, { type: T }>,
  ) => string[];
};

const ENTRY_KEYS: KeysOf = {
  document: ({ document }) => [`doc:${document.path}`],
  code_file: ({ file }) => [`code:${file.path}`],
  test_report: ({ report }) => testFileKeys(report),
  commit: ({ commit }) => [`commit:${commit.sha}`],
  tracked: ({ entry }) => [`${entry.kind}:${entry.number}`],
  tag: ({ tag }) => [`tag:${tag.name}`],
  release: ({ release }) => [`release:${release.tag}`],
  memory: ({ memory }) => [memoryKey(memory)],
  episode: ({ episode }) => [`episode:${episode.id}`],
};

/** `test:<path>` of each test file the report names, once. */
function testFileKeys({ tests }: KnowledgeTestReport): string[] {
  return [...new Set(tests.map((test) => `test:${test.file}`))];
}

/** Lore's key of a removal. */
export function removalKey(removal: KnowledgeRemoval): string {
  return removal.type === "memory"
    ? memoryKey(removal)
    : `${REMOVAL_PREFIX[removal.type]}:${removal.path}`;
}

const REMOVAL_PREFIX = {
  document: "doc",
  code_file: "code",
  test_file: "test",
} as const;

/** Lore's key of a memory: its agent and its key. */
export function memoryKey(memory: { agentId: string; key: string }): string {
  return `memory:${memory.agentId}/${memory.key}`;
}

/** Nothing written yet; outcomes add up with {@link addOutcomes}. */
export const NOTHING_WRITTEN: KnowledgeWriteOutcome = {
  landed: [],
  failed: [],
  created: 0,
  updated: 0,
  unchanged: 0,
};

export function addOutcomes(
  first: KnowledgeWriteOutcome,
  second: KnowledgeWriteOutcome,
): KnowledgeWriteOutcome {
  return {
    landed: [...first.landed, ...second.landed],
    failed: [...first.failed, ...second.failed],
    created: first.created + second.created,
    updated: first.updated + second.updated,
    unchanged: first.unchanged + second.unchanged,
  };
}
