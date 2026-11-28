import styles from "./StateDot.module.scss";

interface StateDotProps {
  enabled: boolean;
  /** Switched on but held by a pause: amber instead of green. */
  paused?: boolean;
  /** Switched on but held by a guard that starts nothing: amber instead of green. */
  held?: boolean;
}

/** A loop's state as a colour: green on, amber paused or held, red off. Decorative; the text beside it says the same. */
export default function StateDot({
  enabled,
  paused = false,
  held = false,
}: StateDotProps) {
  const state = stateOf({ enabled, paused, held });

  return (
    <span
      className={`${styles.dot} ${styles[state]}`}
      data-testid="state-dot"
      data-enabled={enabled}
      data-state={state}
      aria-hidden="true"
    />
  );
}

function stateOf({
  enabled,
  paused,
  held,
}: Required<StateDotProps>): "on" | "off" | "paused" | "held" {
  if (!enabled) {
    return "off";
  }

  if (paused) {
    return "paused";
  }

  return held ? "held" : "on";
}
