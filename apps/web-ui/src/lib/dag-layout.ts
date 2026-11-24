// Layer assignment for assembly-line definition graphs.

import type {
  AssemblyLineDefinition,
  DefinitionEdge,
} from "./assembly-line-definition";

/** Layer index per node: longest acyclic path from source. */
export function layerByLongestPath(
  def: AssemblyLineDefinition,
): Map<string, number> {
  const { layers, indegree, acyclicOut } = forwardGraph(def);
  const nodeIds = def.nodes.map((node) => node.id);
  const queue = nodeIds.filter((id) => indegree[id] === 0);

  for (let head = 0; head < queue.length; head += 1) {
    const id = queue[head];

    acyclicOut.get(id)?.forEach((edge) => {
      layers[edge.to] = Math.max(layers[edge.to], layers[id] + 1);
      indegree[edge.to] -= 1;

      if (indegree[edge.to] === 0) {
        queue.push(edge.to);
      }
    });
  }

  return new Map(Object.entries(layers));
}

/** The definition with its back-edges removed, indexed for a topological walk. Back-edges are dropped rather than followed: a retry loop points at a node the walk has already placed, and honouring it would make every node in the cycle claim a layer deeper than the last, forever. Edges naming an undeclared node go too — a definition can reference a node it does not define, and a layout must not invent one. */
function forwardGraph(def: AssemblyLineDefinition) {
  const cyclic = cyclicEdges(def);
  const declared = new Set(def.nodes.map((node) => node.id));
  const layers: Record<string, number> = {};
  const indegree: Record<string, number> = {};

  for (const node of def.nodes) {
    layers[node.id] = 0;
    indegree[node.id] = 0;
  }
  const acyclicOut = new Map<string, DefinitionEdge[]>();

  for (const edge of def.edges) {
    if (!isForwardEdge(edge, cyclic, declared)) {
      continue;
    }
    indegree[edge.to] += 1;
    acyclicOut.set(edge.from, [...(acyclicOut.get(edge.from) ?? []), edge]);
  }

  return { layers, indegree, acyclicOut };
}

/** Cyclic edges found by DFS; back-edges and self-loops excluded. */
function cyclicEdges(def: AssemblyLineDefinition): Set<DefinitionEdge> {
  const outgoing = new Map<string, DefinitionEdge[]>();

  for (const edge of def.edges) {
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge]);
  }
  const walk: CycleWalk = {
    outgoing,
    cyclic: new Set<DefinitionEdge>(),
    onStack: new Set<string>(),
    done: new Set<string>(),
  };

  visitForCycles(def.entry, walk);

  for (const node of def.nodes) {
    if (!walk.done.has(node.id)) {
      visitForCycles(node.id, walk);
    }
  }

  return walk.cyclic;
}

/** The bookkeeping one depth-first cycle hunt threads through its recursion. */
interface CycleWalk {
  outgoing: Map<string, DefinitionEdge[]>;
  cyclic: Set<DefinitionEdge>;
  onStack: Set<string>;
  done: Set<string>;
}

/** Descend from one node, recording every edge that closes back onto the stack. */
function visitForCycles(id: string, walk: CycleWalk): void {
  const { onStack, done, cyclic, outgoing } = walk;

  onStack.add(id);

  for (const edge of outgoing.get(id) ?? []) {
    if (edge.to === edge.from || onStack.has(edge.to)) {
      cyclic.add(edge);
      continue;
    }

    if (!done.has(edge.to)) {
      visitForCycles(edge.to, walk);
    }
  }

  onStack.delete(id);
  done.add(id);
}

/** Whether this edge advances the layout. A back-edge would make every node in its cycle claim an ever-deeper layer; an edge naming an undeclared node would have the layout invent one. */
function isForwardEdge(
  edge: DefinitionEdge,
  cyclic: Set<DefinitionEdge>,
  declared: Set<string>,
): boolean {
  return !cyclic.has(edge) && declared.has(edge.from) && declared.has(edge.to);
}
