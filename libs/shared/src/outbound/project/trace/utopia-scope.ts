// The Utopia reads of one call of the trace port, all passed through one gate, so a call never has more than {@link UTOPIA_READ_LIMIT} of them in flight however it nests them.

import { createGate, type Gate } from "../../../lib/concurrency/gate.js";
import type { UtopiaReads } from "../../utopia/utopia-reads.js";
import type { UtopiaGraphReads } from "../../utopia/utopia-graph-reads.js";
import { UTOPIA_READ_LIMIT } from "./utopia-code-graph.js";

export type DocumentReads = Pick<UtopiaReads, "documentByExternalId">;
export type GraphReads = Pick<
  UtopiaGraphReads,
  "entitiesByName" | "entitiesContaining" | "entityDetail"
>;

export interface Scope {
  reads: DocumentReads;
  graph: GraphReads;
}

/** The reads behind a fresh gate, for one call of the port. */
export function scopeOf(reads: Scope): Scope {
  return gatedScope(reads, createGate(UTOPIA_READ_LIMIT));
}

/** The reads passed through one gate. */
function gatedScope({ reads, graph }: Scope, gate: Gate): Scope {
  return {
    reads: {
      documentByExternalId: (...args) =>
        gate(() => reads.documentByExternalId(...args)),
    },
    graph: {
      entitiesByName: (...args) => gate(() => graph.entitiesByName(...args)),
      entitiesContaining: (...args) =>
        gate(() => graph.entitiesContaining(...args)),
      entityDetail: (...args) => gate(() => graph.entityDetail(...args)),
    },
  };
}
