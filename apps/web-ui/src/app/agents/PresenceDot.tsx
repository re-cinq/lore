import type { AgentPresence } from "@/lib/agents-api";
import { presenceLabel } from "./presence-label";
import styles from "./PresenceDot.module.scss";

/** Whether the clusters hold the agent's latest version: green on every cluster, yellow not yet on every one, red on none, and red too when a model no cluster can run. Its words are its tooltip and its name. */
export default function PresenceDot({
  presence,
  model,
}: {
  presence: AgentPresence;
  model: string;
}) {
  const label = presenceLabel(presence, model);
  const state = presence.modelAvailable === false ? "none" : presence.state;

  return (
    <span
      className={`${styles.dot} ${styles[state]}`}
      data-testid="presence-dot"
      data-state={state}
      role="img"
      aria-label={label}
      title={label}
    />
  );
}
