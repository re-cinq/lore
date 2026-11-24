// Lore's line as @re-cinq/floor-graph draws it: lore's node types folded into floor's three kinds of worker.
import type {
  AssemblyLineDefinition as FloorLine,
  Visit,
} from "@re-cinq/floor-graph";
import type { AssemblyRunNode } from "@/lib/assembly-run-rows";
import type { NodeRunState } from "@/lib/run-event-reducer";
import { humanStation } from "@/lib/human-station";
import type {
  AssemblyLineDefinition,
  DefinitionEdge,
  DefinitionNode,
  DefinitionNodeType,
} from "@/lib/assembly-line-definition";

type FloorNodeKind = FloorLine["nodes"][number]["type"];

const floorKindOf: Record<DefinitionNodeType, FloorNodeKind> = {
  agent: "agent",
  retrospective: "agent",
  feature_review: "human",
  pr_review: "human",
  validate: "service",
  detect: "service",
  ingest: "service",
  issues: "service",
  merge_step: "service",
  ci_check: "service",
};

export function floorLineOf(definition: AssemblyLineDefinition): FloorLine {
  const { name, description, version, entry, exit, fail } = definition;

  return {
    name,
    description,
    version,
    entry,
    exit,
    fail,
    nodes: definition.nodes.map(floorNodeOf),
    edges: definition.edges.map(floorEdgeOf),
  };
}

/** The run's visit rows as floor-graph's visits: a row with no outcome yet is a visit still open. */
export function visitsOf(rows: readonly AssemblyRunNode[]): Visit[] {
  return rows.map(({ nodeId, iteration, outcome }) =>
    outcome === null
      ? { nodeId, iteration, open: true }
      : { nodeId, iteration, outcome, open: false },
  );
}

/** The visits plus every station the live state has running before its visit row arrived, so it reads as open at once. */
export function liveVisitsOf(
  rows: readonly AssemblyRunNode[],
  nodeStates: Readonly<Record<string, NodeRunState>>,
): Visit[] {
  const visits = visitsOf(rows);
  const recorded = new Set(
    visits.map(({ nodeId, iteration }) => `${nodeId}#${iteration}`),
  );
  const runningAhead = Object.entries(nodeStates)
    .filter(
      ([nodeId, { status, iteration }]) =>
        status === "running" && !recorded.has(`${nodeId}#${iteration}`),
    )
    .map(([nodeId, { iteration }]) => ({ nodeId, iteration, open: true }));

  return [...visits, ...runningAhead];
}

/** Each human station and what it waits on, so floor-graph reads a parked one as waiting rather than working (FR6.23). */
export function waitingOf(
  definition: AssemblyLineDefinition,
): Record<string, string> {
  return Object.fromEntries(
    definition.nodes.flatMap(({ id, type }) => {
      const station = humanStation(type);

      return station ? [[id, station.label]] : [];
    }),
  );
}

function floorNodeOf(node: DefinitionNode): FloorLine["nodes"][number] {
  return {
    id: node.id,
    type: floorKindOf[node.type],
    ...(node.description && { description: node.description }),
  };
}

function floorEdgeOf(edge: DefinitionEdge): FloorLine["edges"][number] {
  return {
    from: edge.from,
    to: edge.to,
    on: edge.on,
    ...(edge.iteration_max !== undefined && {
      iterationMax: edge.iteration_max,
    }),
  };
}
