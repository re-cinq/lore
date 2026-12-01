"use client";

// The graph half of RunVisualizationPanel: connection chip and the floor-graph drawing of the line. Prop-driven, no state or IO of its own (DDAU).
import {
  RunGraphView,
  type AssemblyLineDefinition,
  type RunGraphViewProps,
} from "@re-cinq/floor-graph";
import styles from "./RunVisualizationPanel.module.css";
import {
  connectionLabel,
  endedLabel,
  type ChipState,
} from "@/lib/run-stream-presenter";

/** The run as a picture: the connection chip, the graph itself, and the note that no step ran. */
interface RunGraphSectionProps {
  chipState: ChipState;
  /** How the run ended, read on the chip once it has; null while it runs. */
  runOutcome: string | null;
  /** Why the run is where it is, shown when no step ran. */
  reason: string | null;
  floorDefinition: AssemblyLineDefinition | null;
  /** Every visit of the run; undefined when no step ran. */
  floorRun: RunGraphViewProps["run"];
  /** What each human station waits on, so a parked one reads as waiting. */
  floorWaiting: RunGraphViewProps["waiting"];
  onSelectNode: (nodeId: string) => void;
  selectedNodeId: string | null;
  hasRunData: boolean;
}

export function RunGraphSection(props: RunGraphSectionProps) {
  return (
    <>
      <ConnectionChip state={props.chipState} outcome={props.runOutcome} />
      <Graph {...props} />
      {!props.hasRunData && <EmptyRunNote reason={props.reason} />}
    </>
  );
}

function Graph(props: RunGraphSectionProps) {
  const definition = props.floorDefinition;

  return definition && definition.nodes.length > 0 ? (
    <RunGraphView
      definition={definition}
      run={props.floorRun}
      waiting={props.floorWaiting}
      onSelectNode={props.onSelectNode}
      selectedNodeId={props.selectedNodeId}
    />
  ) : (
    <p className={styles.emptyRun}>
      No assembly-line graph to show for this run.
    </p>
  );
}

/** A run with no step recorded is drawn as its definition; saying so, with the run's reason, keeps a run that did nothing from reading as a page that lost its data. */
function EmptyRunNote({ reason }: { reason: string | null }) {
  return (
    <p role="note" className={styles.emptyRun}>
      No step ran in this run.{reason ? ` ${reason}` : ""}
    </p>
  );
}

interface ConnectionChipProps {
  state: ChipState;
  outcome: string | null;
}

/** How the page is currently receiving events, or how the run ended once nothing live is left. A live region rather than plain text: the transport can change under the reader — a dropped stream falls back to polling — and that is worth announcing rather than silently swapping. */
function ConnectionChip({ state, outcome }: ConnectionChipProps) {
  return (
    <div className={styles.header}>
      <span
        className={`${styles.chip} ${styles[state]}`}
        role="status"
        aria-live="polite"
      >
        {state === "ended" ? endedLabel(outcome) : connectionLabel(state)}
      </span>
    </div>
  );
}
