// The Utopia reads of one call of the trace port, all passed through one gate, so a call never has more than {@link UTOPIA_READ_LIMIT} of them in flight however it nests them; each request of a batch read of many items takes a slot of its own, so the read sends as many at once as the gate leaves it, and a batch read of reads that cannot pass a gate on holds one slot for all of its requests; a neighbours read of many entities holds one slot for all of its requests, which it sends one after the other.

import { createGate, type Gate } from "../../../lib/concurrency/gate.js";
import type { UtopiaReads } from "../../utopia/utopia-reads.js";
import type { UtopiaGraphReads } from "../../utopia/utopia-graph-reads.js";
import { UTOPIA_READ_LIMIT } from "./utopia-code-graph.js";
import { sharedInTraceCall } from "./trace-call.js";

/** The item reads; a reader without the batch read reads item by item, as one does against a Utopia without the batch route. */
export type DocumentReads = Pick<UtopiaReads, "documentByExternalId"> &
  Partial<
    Pick<
      UtopiaReads,
      "documentsByExternalIds" | "documentsByExternalIdsThrough"
    >
  >;
/** The graph reads; a reader without the neighbours read answers neighbours from the entities' details, as one does against a Utopia without the route. */
export type GraphReads = Pick<
  UtopiaGraphReads,
  "entitiesByName" | "entitiesContaining" | "entityDetail"
> &
  Partial<Pick<UtopiaGraphReads, "neighbours" | "edgesOf">>;

export interface Scope {
  reads: DocumentReads;
  graph: GraphReads;
}

/** The reads behind the gate of one call of the port: a fresh gate, or the one gate of the trace call it runs in (`inOneTraceCall`), so a request that asks the port many times at once still has at most {@link UTOPIA_READ_LIMIT} reads in flight. */
export function scopeOf(reads: Scope): Scope {
  return gatedScope(
    reads,
    sharedInTraceCall("utopia read gate", () => createGate(UTOPIA_READ_LIMIT)),
  );
}

/** The reads passed through one gate. */
function gatedScope({ reads, graph }: Scope, gate: Gate): Scope {
  return {
    reads: {
      documentByExternalId: (...args) =>
        gate(() => reads.documentByExternalId(...args)),
      ...gatedBatch(reads, gate),
    },
    graph: {
      entitiesByName: (...args) => gate(() => graph.entitiesByName(...args)),
      entitiesContaining: (...args) =>
        gate(() => graph.entitiesContaining(...args)),
      entityDetail: (...args) => gate(() => graph.entityDetail(...args)),
      ...gatedNeighbours(graph, gate),
      ...gatedEdges(graph, gate),
    },
  };
}

function gatedNeighbours(graph: GraphReads, gate: Gate): Partial<GraphReads> {
  const neighbours = graph.neighbours?.bind(graph);

  return neighbours
    ? { neighbours: (...args) => gate(() => neighbours(...args)) }
    : {};
}

function gatedEdges(graph: GraphReads, gate: Gate): Partial<GraphReads> {
  const edgesOf = graph.edgesOf?.bind(graph);

  return edgesOf ? { edgesOf: (...args) => gate(() => edgesOf(...args)) } : {};
}

function gatedBatch(reads: DocumentReads, gate: Gate): Partial<DocumentReads> {
  const through = reads.documentsByExternalIdsThrough?.bind(reads);

  if (through) {
    return { documentsByExternalIds: through(gate) };
  }
  const batch = reads.documentsByExternalIds?.bind(reads);

  return batch
    ? {
        documentsByExternalIds: (kbId, sourceId, externalIds, read) =>
          gate(() => batch(kbId, sourceId, externalIds, read)),
      }
    : {};
}
