// One repo's code as the Utopia mirror holds it, read for the trace reads that start from code: who points at a file or a definition from the entities on the other side of one predicate (`defines`, `contains`, `covers`, `implemented_by`, `validated_by`, `references`), asked for many entities in one neighbours read, or read from each entity's facts in both directions against a Utopia without that read, and the lines from the `code:` and `.lines` items Lore last pushed, read by their ids, since the lines of an earlier version stay on an entity unconfirmed (FR9.10). Every read is asked once per graph. The items of a read are fetched together, in as few batch requests as Utopia takes, each item's content reduced to what the read needs as soon as it arrives; against a Utopia without the batch route they are read one by one.

import {
  parseStoredTuple,
  storedDefinitions,
  storedRelations,
  storedTestLines,
  storedTestStatements,
  type StoredDefinition,
  rangesNaming,
  storedTestRanges,
  type StoredTestLines,
  type StoredTestRanges,
  type StoredTuple,
} from "../../../domain/utopia/test-coverage/stored-items.js";
import { createHash } from "node:crypto";
import type {
  EntityFact,
  EntityNode,
} from "../../../domain/utopia/read-shapes.js";
import type { UtopiaGraphReads } from "../../utopia/utopia-graph-reads.js";
import {
  CodeGraphNeighbours,
  leanReadOf,
  type Neighbour,
} from "./utopia-code-neighbours.js";
import type { DocsSource, MirroredDocRecords } from "./mirrored-docs-pg.js";
import type { DocumentReads } from "./utopia-scope.js";

export interface CodeGraphReads {
  records: Pick<MirroredDocRecords, "itemIds">;
  reads: DocumentReads;
  /** A graph without the neighbours read answers every neighbour from the entities' details, as one does against a Utopia without the route. */
  graph: Pick<
    UtopiaGraphReads,
    "entitiesByName" | "entitiesContaining" | "entityDetail"
  > &
    Partial<Pick<UtopiaGraphReads, "neighbours">>;
}

/** How many Utopia reads one call of the trace port has in flight at most. */
export const UTOPIA_READ_LIMIT = 8;

const LINES_ID = /\.lines(\.\d+)?$/;

export class UtopiaCodeGraph {
  private readonly memo = new Map<string, Promise<unknown>>();

  private readonly nearby: CodeGraphNeighbours;

  constructor(
    readonly repo: string,
    private readonly source: DocsSource,
    private readonly using: CodeGraphReads,
  ) {
    this.nearby = new CodeGraphNeighbours({
      ...leanReadOf(source.kbId, using.graph),
      facts: (id) => this.facts(id),
      holdsFacts: (id) => this.memo.has(factsKey(id)),
    });
  }

  /** The definitions the file's `code:` items list with their lines; none for a file the mirror never pushed. */
  definitions(path: string): Promise<StoredDefinition[]> {
    return this.once(`definitions ${path}`, async () =>
      (await this.codeTuples(path)).flatMap(storedDefinitions),
    );
  }

  /** The calls the file's definitions make as its `code:` items now state them, each `<caller> <callee>` by entity name, lower-cased: an edge a later push dropped is not among them, though the entity's facts may still list it. */
  references(path: string): Promise<Set<string>> {
    return this.once(`references ${path}`, async () => {
      const tuples = await this.codeTuples(path);
      const pairs = tuples.flatMap((t) => storedRelations(t, "references"));

      return new Set(pairs.map(([from, to]) => edgeKey(from, to)));
    });
  }

  /** The lines and ranges of each test of a test file, from its `.lines` items. */
  testLines(path: string): Promise<StoredTestLines[]> {
    return this.once(`lines ${path}`, async () => {
      const ids = await this.itemIds(`test:${path}`, isLinesId);

      return (await this.readings("lines", ids, testLinesOf)).flat();
    });
  }

  /** The `ranges` values naming `file` of the tests of the test files, `paths` in order, kept only for the tests in `tests` (lower-cased names): what a coverage read needs of the `.lines` items. The items a `testLines` read already holds are taken from it; the others are read together in one batch read. */
  testRangesOf(
    paths: string[],
    file: string,
    tests: ReadonlySet<string>,
  ): Promise<StoredTestRanges[]> {
    const view = `ranges ${file} ${digestOf([...tests].sort())}`;

    return this.once(`${view} ${JSON.stringify(paths)}`, async () => {
      const ids = await this.linesIdsOf(paths);
      const wanted = (test: string) => tests.has(test.toLowerCase());

      this.reuseLines(view, ids, (lines) =>
        testRangesFrom(lines, wanted, file),
      );
      const ranges = await this.readings(view, ids, (content) =>
        testRangesOf(content, wanted, file),
      );

      return ranges.flat();
    });
  }

  /** The ids of the `.lines` items of the test files, `paths` in order. */
  private async linesIdsOf(paths: string[]): Promise<string[]> {
    const ids = await Promise.all(
      paths.map((path) => this.itemIds(`test:${path}`, isLinesId)),
    );

    return ids.flat();
  }

  /** The statements each test of a test file declares, `[test, statement]`, from its `test:` items. */
  testStatements(path: string): Promise<[string, string][]> {
    return this.once(`statements ${path}`, async () => {
      const ids = await this.itemIds(`test:${path}`, isTestId);
      const read = (content: string) => {
        const tuple = parseStoredTuple(content);

        return tuple ? storedTestStatements(tuple) : [];
      };

      return (await this.readings("statements", ids, read)).flat();
    });
  }

  /** The entities of one class, `SourceFile` or `CodeDefinition`, whose name or alias is exactly `name`, the repo's own only. */
  async entities(name: string, kind: string): Promise<Neighbour[]> {
    const found = await this.once(`entities ${name}`, () =>
      this.using.graph.entitiesByName(this.source.kbId, name),
    );

    return found
      .filter((node) => isOfKind(node, kind) && this.owns(node.name))
      .map(({ id, name: named }) => ({ id, name: named }));
  }

  /** The repo's definitions whose symbol is `symbol` in any of its files, `<repo>:<path>#<symbol>`, found by their canonical names, which Utopia matches as soon as it holds the entity, not by the bare `known_as` name, which it matches only once its phrase alignment has bound it. */
  async definitionsOf(symbol: string): Promise<Neighbour[]> {
    const suffix = `#${symbol}`.toLowerCase();
    const found = await this.once(`containing ${suffix}`, () =>
      this.using.graph.entitiesContaining(this.source.kbId, `#${symbol}`),
    );

    return found
      .filter(
        (node) =>
          isOfKind(node, "CodeDefinition") &&
          this.owns(node.name) &&
          endsIn(node.name, suffix),
      )
      .map(({ id, name }) => ({ id, name }));
  }

  /** The entities on the other side of the entity's facts with this predicate, in the direction given, each once. */
  async neighbours(
    id: string,
    predicate: string,
    direction: EntityFact["direction"],
  ): Promise<Neighbour[]> {
    const found = await this.neighboursOf([id], predicate, direction);

    return found.get(id) ?? [];
  }

  /** The same for many entities, by their ids: the ids not asked yet for this predicate and direction go out in one neighbours read, each asked once per graph. Against a Utopia without that read, each entity's neighbours come from its facts. */
  neighboursOf(
    ids: readonly string[],
    predicate: string,
    direction: EntityFact["direction"],
  ): Promise<Map<string, Neighbour[]>> {
    return this.nearby.of(ids, { predicate, direction });
  }

  /** The entity's live facts in both directions, none for an entity the base does not hold. */
  facts(id: string): Promise<EntityFact[]> {
    return this.once(factsKey(id), async () => {
      const detail = await this.using.graph.entityDetail(this.source.kbId, id);

      return detail?.facts ?? [];
    });
  }

  /** The repo-relative path an entity name of this repo carries after `<repo>:`, or null for another repo's. */
  pathOf(name: string): string | null {
    return this.owns(name) ? name.slice(this.repo.length + 1) : null;
  }

  private owns(name: string): boolean {
    return name.toLowerCase().startsWith(`${this.repo.toLowerCase()}:`);
  }

  /** The `code:` items of the file, kept whole: its definitions and its calls are both read from them. */
  private async codeTuples(path: string): Promise<StoredTuple[]> {
    const ids = await this.itemIds(`code:${path}`, isCodeId);
    const tuples = await this.readings("code", ids, parseStoredTuple);

    return tuples.flatMap((tuple) => (tuple ? [tuple] : []));
  }

  /** The ids pushed under one key that pass `wanted`, the key's ids asked once per graph. */
  private async itemIds(
    key: string,
    wanted: (id: string) => boolean,
  ): Promise<string[]> {
    const ids = await this.once(`ids ${key}`, () =>
      this.using.records.itemIds(this.repo, key),
    );

    return ids.filter(wanted);
  }

  /** Keeps, for `view`, what `narrow` makes of each item a `testLines` read already holds and `view` does not, so that item is not read again. */
  private reuseLines<T>(
    view: string,
    ids: string[],
    narrow: (lines: StoredTestLines[]) => T,
  ): void {
    ids.forEach((id) => {
      const lines = this.memo.get(itemKey("lines", id)) as
        Promise<StoredTestLines[][]> | undefined;

      if (lines && !this.memo.has(itemKey(view, id))) {
        this.memo.set(
          itemKey(view, id),
          lines.then((found) => found.map(narrow)),
        );
      }
    });
  }

  /** What `read` makes of each item, in the order of `ids`, none for an id the base holds no live item under; each id is read once per graph and `view`. An id is always read with the same `read` for one `view`. */
  private async readings<T>(
    view: string,
    ids: string[],
    read: (content: string) => T,
  ): Promise<T[]> {
    this.readUnread(view, ids, read);
    const readings = await Promise.all(
      ids.map((id) => this.memo.get(itemKey(view, id)) as Promise<T[]>),
    );

    return readings.flatMap((reading) => reading);
  }

  /** Starts one batch read of the ids not read yet for `view`, and keeps each id's reading, none for an item the base does not hold. */
  private readUnread<T>(
    view: string,
    ids: string[],
    read: (content: string) => T,
  ): void {
    const fresh = [
      ...new Set(ids.filter((id) => !this.memo.has(itemKey(view, id)))),
    ];

    if (fresh.length === 0) {
      return;
    }
    const batch = this.readItems(fresh, read);

    fresh.forEach((id) =>
      this.memo.set(
        itemKey(view, id),
        batch.then((found) => (found.has(id) ? [found.get(id) as T] : [])),
      ),
    );
  }

  /** The items in batch requests, or one by one when this Utopia has no batch route. */
  private async readItems<T>(
    ids: string[],
    read: (content: string) => T,
  ): Promise<Map<string, T>> {
    const { kbId, sourceId } = this.source;
    const { reads } = this.using;
    const batch = reads.documentsByExternalIds
      ? await reads.documentsByExternalIds(kbId, sourceId, ids, read)
      : null;

    if (batch) {
      return batch;
    }
    const each = await Promise.all(
      ids.map(async (id) => {
        const stored = await reads.documentByExternalId(kbId, sourceId, id);

        return stored ? [[id, read(stored.content)] as const] : [];
      }),
    );

    return new Map(each.flat());
  }

  private once<T>(key: string, read: () => Promise<T>): Promise<T> {
    const known = this.memo.get(key) as Promise<T> | undefined;
    const started = known ?? read();

    this.memo.set(key, started);

    return started;
  }
}

/** The memo key of one entity's facts. */
function factsKey(id: string): string {
  return `facts ${id}`;
}

/** The memo key of one item's reading for one view, apart from the keys of whole reads. */
function itemKey(view: string, id: string): string {
  return `item ${view} ${id}`;
}

/** A short stable name for a list of names, to key a memo by. */
function digestOf(names: string[]): string {
  return createHash("sha256")
    .update(names.join("\n"))
    .digest("hex")
    .slice(0, 16);
}

/** One call edge by its two entity names, whatever case Utopia gives them back in. */
export function edgeKey(from: string, to: string): string {
  return `${from} ${to}`.toLowerCase();
}

/** Utopia keys a class in snake case (`source_file`) and labels it as Lore pushed it (`SourceFile`). */
function isOfKind(node: EntityNode, kind: string): boolean {
  const wanted = squashed(kind);

  return [node.typeKey, node.typeLabel].some(
    (given) => given !== null && squashed(given) === wanted,
  );
}

/** Whether the name ends in the lower-cased suffix, whatever case Utopia gives it back in. */
function endsIn(name: string, suffix: string): boolean {
  return name.toLowerCase().endsWith(suffix);
}

function squashed(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** The `ranges` values naming `file` of the wanted tests of a `.lines` item; none from text that is no such item. */
function testRangesOf(
  content: string,
  wanted: (test: string) => boolean,
  file: string,
): StoredTestRanges[] {
  const tuple = parseStoredTuple(content);

  return tuple ? storedTestRanges(tuple, wanted, file) : [];
}

/** The same, from the lines a `testLines` read already holds. */
function testRangesFrom(
  lines: StoredTestLines[],
  wanted: (test: string) => boolean,
  file: string,
): StoredTestRanges[] {
  return lines
    .filter(({ test }) => wanted(test))
    .map(({ test, ranges }) => ({ test, ranges: rangesNaming(ranges, file) }));
}

/** A `.lines` item's tests and their lines; none from text that is no such item. */
function testLinesOf(content: string): StoredTestLines[] {
  const tuple = parseStoredTuple(content);

  return tuple ? storedTestLines(tuple) : [];
}

function isCodeId(id: string): boolean {
  return id.startsWith("code:");
}

function isLinesId(id: string): boolean {
  return LINES_ID.test(id);
}

function isTestId(id: string): boolean {
  return !LINES_ID.test(id);
}
