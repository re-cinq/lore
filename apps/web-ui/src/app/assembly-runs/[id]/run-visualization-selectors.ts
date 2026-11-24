// Pure derivations for RunVisualizationPanel: no JSX, no hooks — just "given this state, what should the panel show".
import type { NodeRunState, RunLiveState } from "@/lib/run-event-reducer";
import type { TaskRuntimeEvent } from "@/lib/task-runtime";

/** Run data exists once the walk visited a node (persisted row or left-idle live stream). */
export function participated(state: NodeRunState): boolean {
  return state.status !== "idle" || state.transcript.length > 0;
}

/** The selected node's current run state, or null when nothing is selected — mirrors the object-index lookup Object[key] would give. */
export function pickSelectedState(
  nodeStates: Readonly<Record<string, NodeRunState>>,
  selectedNodeId: string | null,
): NodeRunState | null {
  return selectedNodeId === null ? null : nodeStates[selectedNodeId];
}

/** True once the walk has visited something worth showing — either persisted rows or a live-but-idle stream. */
export function computeHasRunData(
  nodeCount: number,
  nodeStates: Readonly<Record<string, NodeRunState>>,
): boolean {
  return nodeCount > 0 || Object.values(nodeStates).some(participated);
}

/** What the selected node's transcript folds in from the live run: the task's transitions, and the newest agent event, whose every change pulls the turns stored since. */
export function transcriptFeed(
  state: Pick<RunLiveState, "lastEventId">,
  taskEvents: readonly TaskRuntimeEvent[] | undefined,
) {
  return { taskEvents, liveEventId: state.lastEventId ?? undefined };
}
