"use client";

// The graph half of RunVisualizationPanel: connection chip, the maximize toggle and the floor-graph drawing of the line. Prop-driven, no state or IO of its own (DDAU).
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
  /** Whether the graph fills the window instead of its box on the page. */
  maximized: boolean;
  onToggleMaximized: () => void;
}

export function RunGraphSection(props: RunGraphSectionProps) {
  return (
    <div className={props.maximized ? styles.graphBackdrop : undefined}>
      <div
        data-testid="run-graph-frame"
        data-maximized={props.maximized}
        className={props.maximized ? styles.graphMaximized : styles.graphFrame}
      >
        <GraphHeader {...props} />
        <Graph {...props} />
        {!props.hasRunData && <EmptyRunNote reason={props.reason} />}
      </div>
    </div>
  );
}

/** The chip, and the maximize toggle when there is a graph to enlarge. */
function GraphHeader(props: RunGraphSectionProps) {
  return (
    <div className={styles.header}>
      <ConnectionChip state={props.chipState} outcome={props.runOutcome} />
      {hasGraph(props.floorDefinition) && (
        <MaximizeButton
          maximized={props.maximized}
          onToggle={props.onToggleMaximized}
        />
      )}
    </div>
  );
}

function hasGraph(
  definition: AssemblyLineDefinition | null,
): definition is AssemblyLineDefinition {
  return (definition?.nodes.length ?? 0) > 0;
}

interface MaximizeButtonProps {
  maximized: boolean;
  onToggle: () => void;
}

function MaximizeButton({ maximized, onToggle }: MaximizeButtonProps) {
  return (
    <button
      type="button"
      className={styles.maximizeButton}
      aria-pressed={maximized}
      onClick={onToggle}
    >
      {maximized ? "Restore graph" : "Maximize graph"}
    </button>
  );
}

function Graph(props: RunGraphSectionProps) {
  const definition = props.floorDefinition;

  return hasGraph(definition) ? (
    <RunGraphView
      definition={definition}
      run={props.floorRun}
      waiting={props.floorWaiting}
      onSelectNode={props.onSelectNode}
      selectedNodeId={props.selectedNodeId}
      fit={props.maximized ? "box" : "width"}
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
    <span
      className={`${styles.chip} ${styles[state]}`}
      role="status"
      aria-live="polite"
    >
      {state === "ended" ? endedLabel(outcome) : connectionLabel(state)}
    </span>
  );
}
