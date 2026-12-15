// An in-memory knowledge layer, read and write side (specs/utopia-graph-mirror FR21.18): what it is written it holds under Lore's keys, one store per scope, so a test can write through the port and read back what it wrote. It holds a store of a kind only once something of that kind was written there.

import type {
  KnowledgeFetch,
  KnowledgeHit,
  KnowledgeKind,
  KnowledgeLayer,
  KnowledgeScope,
  KnowledgeSearch,
  KnowledgeSearchOptions,
} from "./knowledge-port.js";
import {
  NOTHING_WRITTEN,
  addOutcomes,
  entryKeys,
  entryKind,
  removalKey,
  type KnowledgeEntry,
  type KnowledgeRemoval,
  type KnowledgeWriteOutcome,
  type KnowledgeWriter,
} from "./knowledge-write.js";
import type { TestDescriptor } from "../../../domain/test-report.js";
import type { TrackedEntry } from "../../../domain/github-entries.js";
import type {
  KnowledgeCodeFile,
  KnowledgeTestReport,
} from "../../../domain/knowledge-items.js";

/** Why the layer refuses to write a key, or null to write it. */
export type RefuseWrite = (key: string) => string | null;

/** Each kind's texts by Lore's key. */
type Store = Map<KnowledgeKind, Map<string, string>>;

type Counted = "created" | "updated" | "unchanged";

export class InMemoryKnowledgeLayer implements KnowledgeLayer, KnowledgeWriter {
  private readonly stores = new Map<string, Store>();

  constructor(private readonly refuse: RefuseWrite = () => null) {}

  async write(
    scope: KnowledgeScope,
    entries: readonly KnowledgeEntry[],
  ): Promise<KnowledgeWriteOutcome> {
    let outcome = NOTHING_WRITTEN;

    for (const entry of entries) {
      outcome = addOutcomes(outcome, await this.writeEntry(scope, entry));
    }

    return outcome;
  }

  async remove(
    scope: KnowledgeScope,
    removals: readonly KnowledgeRemoval[],
  ): Promise<KnowledgeWriteOutcome> {
    return removals
      .map((removal) => this.removeOne(scope, removal))
      .reduce(addOutcomes, NOTHING_WRITTEN);
  }

  /** A removal takes a key out at once, so there is nothing left to sweep. */
  async sweep(): Promise<void> {}

  async holds(
    scope: KnowledgeScope,
    kinds?: readonly KnowledgeKind[],
  ): Promise<KnowledgeKind[]> {
    const held = [...this.store(scope).keys()];

    return kinds ? held.filter((kind) => kinds.includes(kind)) : held;
  }

  async search(
    scope: KnowledgeScope,
    query: string,
    options: KnowledgeSearchOptions,
  ): Promise<KnowledgeSearch> {
    const held = await this.holds(scope, options.kinds);

    if (held.length === 0) {
      return { status: "not_set_up" };
    }
    const hits = this.matches(scope, query.toLowerCase(), held);
    const { offset, topK } = options.window;

    return {
      status: "ok",
      store: scopeName(scope),
      hits: hits.slice(offset, offset + topK),
      hasMore: hits.length > offset + topK,
    };
  }

  async fetch(
    scope: KnowledgeScope,
    kind: KnowledgeKind,
    key: string,
  ): Promise<KnowledgeFetch> {
    const texts = this.store(scope).get(kind);

    if (!texts) {
      return { status: "not_set_up" };
    }
    const content = texts.get(key);

    return content === undefined
      ? { status: "not_found" }
      : { status: "found", content };
  }

  /** No base lives outside a scope here. */
  async searchBase(): Promise<KnowledgeSearch> {
    return { status: "not_set_up" };
  }

  /** A memory written as no longer live is removed, as Utopia tombstones it. */
  private async writeEntry(
    scope: KnowledgeScope,
    entry: KnowledgeEntry,
  ): Promise<KnowledgeWriteOutcome> {
    if (entry.type === "memory" && !entry.memory.live) {
      return this.removeOne(scope, { type: "memory", ...entry.memory });
    }
    const texts = textsOf(entry);

    return entryKeys(entry)
      .map((key) =>
        this.put(scope, entryKind(entry), key, texts.get(key) ?? ""),
      )
      .reduce(addOutcomes, NOTHING_WRITTEN);
  }

  private removeOne(
    scope: KnowledgeScope,
    removal: KnowledgeRemoval,
  ): KnowledgeWriteOutcome {
    const key = removalKey(removal);
    const reason = this.refusal(scope, entryKind(removal), key);

    if (reason === null) {
      this.store(scope).get(entryKind(removal))?.delete(key);
    }

    return keyOutcome(key, reason, null);
  }

  private put(
    scope: KnowledgeScope,
    kind: KnowledgeKind,
    key: string,
    text: string,
  ): KnowledgeWriteOutcome {
    const reason = this.refusal(scope, kind, key);

    if (reason !== null) {
      return keyOutcome(key, reason, null);
    }
    const texts = this.textsIn(scope, kind);
    const before = texts.get(key);

    texts.set(key, text);

    return keyOutcome(key, null, countOf(before, text));
  }

  /** The org's store keeps memories and episodes alone, as Utopia's does. */
  private refusal(
    scope: KnowledgeScope,
    kind: KnowledgeKind,
    key: string,
  ): string | null {
    return "org" in scope && !ORG_KINDS.includes(kind)
      ? "the org's store keeps only memories and episodes"
      : this.refuse(key);
  }

  private textsIn(
    scope: KnowledgeScope,
    kind: KnowledgeKind,
  ): Map<string, string> {
    const store = this.store(scope);
    const texts = store.get(kind) ?? new Map<string, string>();

    store.set(kind, texts);

    return texts;
  }

  private matches(
    scope: KnowledgeScope,
    query: string,
    kinds: readonly KnowledgeKind[],
  ): KnowledgeHit[] {
    return kinds.flatMap((kind) =>
      [...(this.store(scope).get(kind) ?? [])]
        .filter(([, text]) => text.toLowerCase().includes(query))
        .map(([key, text]) => ({ kind, key, text, score: 1, seq: 0 })),
    );
  }

  private store(scope: KnowledgeScope): Store {
    const name = scopeName(scope);
    const store = this.stores.get(name) ?? new Map();

    this.stores.set(name, store);

    return store;
  }
}

const ORG_KINDS: readonly KnowledgeKind[] = ["memories", "episodes"];

function countOf(before: string | undefined, text: string): Counted {
  if (before === undefined) {
    return "created";
  }

  return before === text ? "unchanged" : "updated";
}

function keyOutcome(
  key: string,
  reason: string | null,
  counted: Counted | null,
): KnowledgeWriteOutcome {
  return {
    ...NOTHING_WRITTEN,
    landed: reason === null ? [key] : [],
    failed: reason === null ? [] : [{ key, reason }],
    ...(counted ? { [counted]: 1 } : {}),
  };
}

/** Each repository is its own store, matched without regard to case; the org's store is `org`. */
function scopeName(scope: KnowledgeScope): string {
  return "repo" in scope ? `repo:${scope.repo.toLowerCase()}` : "org";
}

/** The text the double keeps under each of an entry's keys: what a reader would search. */
function textsOf(entry: KnowledgeEntry): Map<string, string> {
  if (entry.type === "test_report") {
    return testTexts(entry.report);
  }
  const [key = ""] = entryKeys(entry);
  const textOf = TEXTS[entry.type] as (one: KnowledgeEntry) => string;

  return new Map([[key, textOf(entry)]]);
}

/** Each test file's text: the names of its tests, then their results, so a test that turns from failed to passed is written anew. */
function testTexts({
  tests,
  results,
}: KnowledgeTestReport): Map<string, string> {
  const files = new Map<string, TestDescriptor[]>();

  for (const test of tests) {
    files.set(`test:${test.file}`, [
      ...(files.get(`test:${test.file}`) ?? []),
      test,
    ]);
  }

  return new Map(
    [...files].map(([key, inFile]) => [key, testFileText(inFile, results)]),
  );
}

function testFileText(
  tests: readonly TestDescriptor[],
  results: KnowledgeTestReport["results"],
): string {
  const ids = new Set(tests.map((test) => test.id));

  return [
    ...tests.map((test) => test.name),
    JSON.stringify(results.filter((result) => ids.has(result.id))),
  ].join("\n");
}

type TextOf = {
  [T in Exclude<KnowledgeEntry["type"], "test_report">]: (
    entry: Extract<KnowledgeEntry, { type: T }>,
  ) => string;
};

const TEXTS: TextOf = {
  document: ({ document }) => document.content,
  code_file: ({ file }) => codeFileText(file),
  commit: ({ commit }) => `${commit.subject}\n\n${commit.body}`,
  tracked: ({ entry }) => trackedText(entry),
  tag: ({ tag }) => tag.name,
  release: ({ release }) => `${release.name || release.tag}\n\n${release.body}`,
  memory: ({ memory }) => `${memory.key}\n\n${memory.value}`,
  episode: ({ episode }) => episode.content,
};

/** An issue's or pull request's text: its title and body, then the whole of it, so one that is only closed, merged or relabelled is written anew. */
function trackedText(entry: TrackedEntry): string {
  return [entry.title, "", entry.body, JSON.stringify(entry)].join("\n");
}

/** A source file's text: its definitions' names, then the whole of what it defines and imports, so a file that only gains an import is written anew. */
function codeFileText({ symbols, imports }: KnowledgeCodeFile): string {
  return [
    ...symbols.map((symbol) => symbol.name),
    JSON.stringify({ symbols, imports }),
  ].join("\n");
}
