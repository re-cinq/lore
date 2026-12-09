// The entities on the other side of one predicate of the entities of a code graph, each entity asked once per predicate and direction: many entities in one neighbours read of Utopia, or each from its facts against a Utopia without that read. Either way an entity's neighbours are the same, each once, by name and then by id: Utopia's neighbours read and its entity detail list them in different orders, so neither order is kept.

import type { EntityFact } from "../../../domain/utopia/read-shapes.js";
import type { NeighboursRead } from "../../utopia/utopia-neighbours.js";

/** An entity on the far side of a fact. */
export interface Neighbour {
  id: string;
  name: string;
}

/** One predicate read in one direction. */
export interface Edge {
  predicate: string;
  direction: EntityFact["direction"];
}

/** Where a code graph's neighbours come from. */
export interface NeighbourSources {
  /** Utopia's neighbours read for the graph's base; null from a Utopia without the route, and absent on a graph without the read. */
  lean?: (
    ids: string[],
    edge: Edge,
  ) => Promise<Map<string, Neighbour[]> | null>;
  /** The entity's live facts in both directions, read once per graph. */
  facts(id: string): Promise<EntityFact[]>;
  /** Whether the graph already read, or is reading, the entity's facts. */
  holdsFacts(id: string): boolean;
}

export class CodeGraphNeighbours {
  private readonly memo = new Map<string, Promise<Neighbour[]>>();

  constructor(private readonly from: NeighbourSources) {}

  /** The neighbours of each id over `edge`, by id: the ids not asked yet go out in one neighbours read. */
  async of(
    ids: readonly string[],
    edge: Edge,
  ): Promise<Map<string, Neighbour[]>> {
    this.askUnasked(ids, edge);
    const found = await Promise.all(
      ids.map(
        (id) => this.memo.get(neighbourKey(edge, id)) ?? Promise.resolve([]),
      ),
    );

    return new Map(ids.map((id, at) => [id, found[at]]));
  }

  /** Starts one neighbours read of the ids not asked yet over `edge` and keeps each id's neighbours; an id whose facts the graph already holds is answered from them. */
  private askUnasked(ids: readonly string[], edge: Edge): void {
    const fresh = [
      ...new Set(ids.filter((id) => !this.memo.has(neighbourKey(edge, id)))),
    ];
    const asked = fresh.filter((id) => !this.from.holdsFacts(id));
    const lean = this.lean(asked, edge);

    fresh.forEach((id) =>
      this.memo.set(
        neighbourKey(edge, id),
        asked.includes(id)
          ? lean.then((found) => found?.get(id) ?? this.fromFacts(id, edge))
          : this.fromFacts(id, edge),
      ),
    );
  }

  /** The neighbours of the ids from Utopia's neighbours read, each once, or null when the graph or its Utopia has none. */
  private async lean(
    ids: string[],
    edge: Edge,
  ): Promise<Map<string, Neighbour[]> | null> {
    const found =
      this.from.lean && ids.length > 0 ? await this.from.lean(ids, edge) : null;

    return found && new Map([...found].map(([id, all]) => [id, inOrder(all)]));
  }

  /** The neighbours over `edge` the entity's facts list, each once, in the order the neighbours read's are kept in. */
  private async fromFacts(id: string, edge: Edge): Promise<Neighbour[]> {
    const facts = await this.from.facts(id);

    return inOrder(
      facts.flatMap((fact) =>
        isOver(fact, edge) && fact.otherId !== null
          ? [{ id: fact.otherId, name: fact.otherName ?? "" }]
          : [],
      ),
    );
  }
}

/** The neighbours read of a graph for one base, when the graph has one. */
export function leanReadOf(
  kbId: string,
  graph: { neighbours?: NeighboursRead },
): Pick<NeighbourSources, "lean"> {
  const neighbours = graph.neighbours?.bind(graph);

  return neighbours
    ? {
        lean: (ids, { predicate, direction }) =>
          neighbours(kbId, ids, predicate, direction),
      }
    : {};
}

function isOver(fact: EntityFact, edge: Edge): boolean {
  return fact.predicate === edge.predicate && fact.direction === edge.direction;
}

/** The memo key of one entity's neighbours over one predicate and direction. */
function neighbourKey({ predicate, direction }: Edge, id: string): string {
  return `nb ${predicate} ${direction} ${id}`;
}

/** The entities once each, by name and then by id, compared by code unit, whatever order and collation Utopia answered them in. */
function inOrder(entities: Neighbour[]): Neighbour[] {
  return distinct(entities).sort(
    (a, b) => compared(a.name, b.name) || compared(a.id, b.id),
  );
}

function compared(a: string, b: string): number {
  if (a === b) {
    return 0;
  }

  return a < b ? -1 : 1;
}

/** The entities once each, by id. */
export function distinct(entities: Neighbour[]): Neighbour[] {
  return [...new Map(entities.map((entity) => [entity.id, entity])).values()];
}
