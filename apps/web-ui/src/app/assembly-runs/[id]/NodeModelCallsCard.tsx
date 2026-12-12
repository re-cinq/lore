"use client";

// The model calls one attempt made (run-viz FR4.1i), from the floor's llm_call records: an agent's per model, a service station's per call. Nothing called and no fallback, nothing drawn.
import CollapsibleCard from "@/components/CollapsibleCard";
import type { AssemblyRunNode } from "@/lib/assembly-runs";
import {
  readVisitFallbacks,
  readVisitModelCalls,
  type VisitFallback,
  type VisitModelCall,
} from "@/lib/visit-reads";
import { useVisitRead } from "./use-visit-read";
import styles from "./AttemptCards.module.css";

interface NodeModelCallsCardProps {
  runId: string;
  attempt: AssemblyRunNode;
}

export default function NodeModelCallsCard({
  runId,
  attempt,
}: NodeModelCallsCardProps) {
  const refreshKey = attempt.outcome ?? "open";
  const calls = useVisitRead(
    readVisitModelCalls,
    runId,
    attempt.stationRunId,
    refreshKey,
  );
  const fallbacks = useVisitRead(
    readVisitFallbacks,
    runId,
    attempt.stationRunId,
    refreshKey,
  );

  return <ModelCallsView calls={calls} fallbacks={fallbacks} />;
}

interface ModelCallsViewProps {
  calls: readonly VisitModelCall[];
  fallbacks?: readonly VisitFallback[];
}

export function ModelCallsView({ calls, fallbacks = [] }: ModelCallsViewProps) {
  if (calls.length === 0 && fallbacks.length === 0) {
    return null;
  }
  const total = calls.reduce((sum, call) => sum + (call.costUsd ?? 0), 0);

  return (
    <CollapsibleCard
      title="Model calls"
      defaultOpen
      labels={[`${calls.length}`, dollars(total), cachedShare(calls)]}
    >
      {fallbacks.map(fallbackNote)}
      {calls.length > 0 && <CallsTable calls={calls} />}
    </CollapsibleCard>
  );
}

function fallbackNote(fallback: VisitFallback) {
  return (
    <p role="note" key="fallback">
      {`Fell back from ${fallback.model ?? "its model"} to ${fallback.fallback ?? "its fallback"} after the agent exited with ${fallback.exitCode ?? "an error"}.`}
    </p>
  );
}

function CallsTable({ calls }: { calls: readonly VisitModelCall[] }) {
  return (
    <table className={styles.table}>
      <thead>
        <tr>
          <th>Model</th>
          <th>Tokens in (cached) / out</th>
          <th>Cost</th>
        </tr>
      </thead>
      <tbody>{calls.map(callRow)}</tbody>
    </table>
  );
}

function callRow(call: VisitModelCall, place: number) {
  return (
    <tr key={`${call.seq}-${place}`}>
      <td className={styles.mono}>{call.model ?? "—"}</td>
      <td>{`${tokensIn(call)} / ${call.tokensOut ?? "—"}`}</td>
      <td>{call.costUsd === null ? "—" : dollars(call.costUsd)}</td>
    </tr>
  );
}

function tokensIn(call: VisitModelCall): string {
  if (call.tokensIn === null) {
    return "—";
  }
  const share = cachedShare([call]);

  return share === null ? `${call.tokensIn}` : `${call.tokensIn} (${share})`;
}

/** The share of everything read that came from a cache, over the calls that said; null when none did. */
function cachedShare(calls: readonly VisitModelCall[]): string | null {
  const cached = calls.filter((call) => call.cacheReadTokens !== null);
  const read = cached.reduce((sum, call) => sum + (call.tokensIn ?? 0), 0);

  if (read === 0) {
    return null;
  }
  const fromCache = cached.reduce(
    (sum, call) => sum + (call.cacheReadTokens ?? 0),
    0,
  );

  return `${Math.round((fromCache / read) * 100)}% cached`;
}

function dollars(amount: number): string {
  return `$${amount.toFixed(4)}`;
}
