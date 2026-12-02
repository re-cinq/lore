// One repo's code as the Utopia mirror holds it, read for the trace reads that start from code: who points at a file or a definition from its entity's facts in both directions (`defines`, `contains`, `covers`, `implemented_by`, `validated_by`, `references`), and the lines from the `code:` and `.lines` items Lore last pushed, read by their ids, since the lines of an earlier version stay on an entity unconfirmed (FR9.10). Every read is asked once per graph.

import {
  parseStoredTuple,
  storedDefinitions,
  storedRelations,
  storedTestLines,
  storedTestStatements,
  type StoredDefinition,
  type StoredTestLines,
} from "../../../domain/utopia/test-coverage/stored-items.js";
import type {
  EntityFact,
  EntityNode,
} from "../../../domain/utopia/read-shapes.js";
import type { UtopiaReads } from "../../utopia/utopia-reads.js";
import type { UtopiaGraphReads } from "../../utopia/utopia-graph-reads.js";
import type { DocsSource, MirroredDocRecords } from "./mirrored-docs-pg.js";

/** An entity on the far side of a fact. */
export interface Neighbour {
  id: string;
  name: string;
}

export interface CodeGraphReads {
  records: Pick<MirroredDocRecords, "itemIds">;
  reads: Pick<UtopiaReads, "documentByExternalId">;
  graph: Pick<
    UtopiaGraphReads,
    "entitiesByName" | "entitiesContaining" | "entityDetail"
  >;
}

/** How many Utopia reads one call of the trace port has in flight at most. */
export const UTOPIA_READ_LIMIT = 8;

const LINES_ID = /\.lines(\.\d+)?$/;

export class UtopiaCodeGraph {
  private readonly memo = new Map<string, Promise<unknown>>();

  constructor(
    readonly repo: string,
    private readonly source: DocsSource,
    private readonly using: CodeGraphReads,
  ) {}

  /** The definitions the file's `code:` items list with their lines; none for a file the mirror never pushed. */
  definitions(path: string): Promise<StoredDefinition[]> {
    return this.once(`definitions ${path}`, async () =>
      (await this.tuples(`code:${path}`, isCodeId)).flatMap(storedDefinitions),
    );
  }

  /** The calls the file's definitions make as its `code:` items now state them, each `<caller> <callee>` by entity name, lower-cased: an edge a later push dropped is not among them, though the entity's facts may still list it. */
  references(path: string): Promise<Set<string>> {
    return this.once(`references ${path}`, async () => {
      const tuples = await this.tuples(`code:${path}`, isCodeId);
      const pairs = tuples.flatMap((t) => storedRelations(t, "references"));

      return new Set(pairs.map(([from, to]) => edgeKey(from, to)));
    });
  }

  /** The lines and ranges of each test of a test file, from its `.lines` items. */
  testLines(path: string): Promise<StoredTestLines[]> {
    return this.once(`lines ${path}`, async () =>
      (await this.tuples(`test:${path}`, isLinesId)).flatMap(storedTestLines),
    );
  }

  /** The statements each test of a test file declares, `[test, statement]`, from its `test:` items. */
  testStatements(path: string): Promise<[string, string][]> {
    return this.once(`statements ${path}`, async () =>
      (await this.tuples(`test:${path}`, isTestId)).flatMap(
        storedTestStatements,
      ),
    );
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

  /** The entities on the other side of the entity's facts with this predicate, in the direction given. */
  async neighbours(
    id: string,
    predicate: string,
    direction: EntityFact["direction"],
  ): Promise<Neighbour[]> {
    const facts = await this.facts(id);

    return facts.flatMap((fact) =>
      fact.predicate === predicate &&
      fact.direction === direction &&
      fact.otherId !== null
        ? [{ id: fact.otherId, name: fact.otherName ?? "" }]
        : [],
    );
  }

  /** The entity's live facts in both directions, none for an entity the base does not hold. */
  facts(id: string): Promise<EntityFact[]> {
    return this.once(`facts ${id}`, async () => {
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

  /** The stored items of one key whose ids pass `wanted`, each id and each item read once per graph. */
  private async tuples(key: string, wanted: (id: string) => boolean) {
    const ids = await this.once(`ids ${key}`, () =>
      this.using.records.itemIds(this.repo, key),
    );
    const tuples = await Promise.all(
      ids.filter(wanted).map((id) => this.storedItem(id)),
    );

    return tuples.flatMap((tuple) => (tuple ? [tuple] : []));
  }

  private storedItem(id: string) {
    return this.once(`item ${id}`, async () => {
      const stored = await this.using.reads.documentByExternalId(
        this.source.kbId,
        this.source.sourceId,
        id,
      );

      return stored ? parseStoredTuple(stored.content) : null;
    });
  }

  private once<T>(key: string, read: () => Promise<T>): Promise<T> {
    const known = this.memo.get(key) as Promise<T> | undefined;
    const started = known ?? read();

    this.memo.set(key, started);

    return started;
  }
}

/** The entities once each, by id. */
export function distinct(entities: Neighbour[]): Neighbour[] {
  return [...new Map(entities.map((entity) => [entity.id, entity])).values()];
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

function isCodeId(id: string): boolean {
  return id.startsWith("code:");
}

function isLinesId(id: string): boolean {
  return LINES_ID.test(id);
}

function isTestId(id: string): boolean {
  return !LINES_ID.test(id);
}
