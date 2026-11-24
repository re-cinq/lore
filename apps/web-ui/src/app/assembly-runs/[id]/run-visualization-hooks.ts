// Derived-state hooks for RunVisualizationPanel: each takes the panel's raw state and memoizes one view of it (the floor-graph inputs, the selected node's detail).
import { useMemo } from "react";
import type { AssemblyLineDefinition } from "@/lib/assembly-line-definition";
import type { AssemblyRunNode } from "@/lib/assembly-runs";
import type { NodeRunState } from "@/lib/run-event-reducer";
import { takenEdgeKeys } from "@/lib/run-taken-edges";
import { latestRowByNode } from "@/lib/run-replay-view";
import { stepViews } from "@/lib/step-presenter";
import {
  computeHasRunData,
  pickSelectedState,
} from "./run-visualization-selectors";
import { floorLineOf, liveVisitsOf, waitingOf } from "./floor-graph-line";

/** The graph the page draws: the line, and every visit the run made. */
interface RunGraphInput {
  nodes: readonly AssemblyRunNode[];
  definition: AssemblyLineDefinition | null;
  nodeStates: Readonly<Record<string, NodeRunState>>;
}

/** The graph the page draws. Every visit goes in, not the latest per node: floor counts visits per station, and a station the live state has running is open before its row arrives. */
export function useRunGraph(input: RunGraphInput) {
  const { nodes, definition, nodeStates } = input;
  const hasRunData = computeHasRunData(nodes.length, nodeStates);
  const latestRows = useMemo(() => latestRowByNode(nodes), [nodes]);
  const floor = useFloorGraphInputs(input);

  return {
    hasRunData,
    latestRows,
    ...floor,
    nodeCount: definition?.nodes.length ?? 0,
  };
}

/** What floor-graph draws from: the line, its waiting stations and every visit. Each is memoized on what it is built from, since floor-graph relayouts when the line's identity changes. */
function useFloorGraphInputs({ nodes, definition, nodeStates }: RunGraphInput) {
  const floorDefinition = useMemo(
    () => (definition ? floorLineOf(definition) : null),
    [definition],
  );
  const floorWaiting = useMemo(
    () => (definition ? waitingOf(definition) : undefined),
    [definition],
  );
  const floorRun = useMemo(() => {
    const visits = liveVisitsOf(nodes, nodeStates);

    return visits.length > 0 ? { visits } : undefined;
  }, [nodes, nodeStates]);

  return { floorDefinition, floorWaiting, floorRun };
}

interface SelectedNodeInput {
  nodes: readonly AssemblyRunNode[];
  definition: AssemblyLineDefinition | null;
  reason: string | null;
  selectedNodeId: string | null;
  nodeStates: Readonly<Record<string, NodeRunState>>;
}

/** Everything the inspector needs about the selected node. Its walk rows are the source for the attempt history and the per-attempt pod logs; what each visit was GIVEN is per-visit state like its outcome, and rides those rows rather than the event stream, since no pod echoes its own prompt. */
export function useSelectedNode(input: SelectedNodeInput) {
  const { nodes, definition, reason, selectedNodeId, nodeStates } = input;
  const selected = pickSelectedState(nodeStates, selectedNodeId);
  const selectedRows = useMemo(
    () => nodes.filter((node) => node.nodeId === selectedNodeId),
    [nodes, selectedNodeId],
  );
  const nodeInputs = useNodeInputs(selectedRows);
  const selectedAttempts = useMemo(
    () => stepViews(definition, selectedRows, reason),
    [definition, selectedRows, reason],
  );
  const takenEdges = useMemo(
    () => takenEdgeKeys(definition, nodes),
    [definition, nodes],
  );

  return { selected, selectedRows, nodeInputs, selectedAttempts, takenEdges };
}

/** What each visit was GIVEN, per attempt. A visit with no recorded input contributes nothing rather than an empty entry — the inspector lists inputs, and a blank row reads as "given nothing" rather than "not recorded". */
function useNodeInputs(selectedRows: readonly AssemblyRunNode[]) {
  return useMemo(
    () =>
      selectedRows.flatMap((node) =>
        node.input ? [{ iteration: node.iteration, ...node.input }] : [],
      ),
    [selectedRows],
  );
}
