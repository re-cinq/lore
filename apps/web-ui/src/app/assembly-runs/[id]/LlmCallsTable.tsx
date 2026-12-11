import CollapsibleCard from "@/components/CollapsibleCard";
import Linkified from "@/components/Linkified";
import { StatusPill } from "@/components/StatusPill";
import { TimeAgo } from "@/components/TimeAgo";
import type { TaskRuntimeLlmCall } from "@/lib/task-runtime";
import styles from "./LlmCallsTable.module.css";

interface LlmCallProps {
  call: TaskRuntimeLlmCall;
  repo: string;
}

export interface LlmCallsTableProps {
  llmCalls: TaskRuntimeLlmCall[];
  repo: string;
}

/** Per-run LLM cost/token rows (pipeline.llm_calls). Pure render. */
export default function LlmCallsTable({ llmCalls, repo }: LlmCallsTableProps) {
  return (
    <CollapsibleCard
      title="LLM Calls"
      defaultOpen
      emptyState="No LLM calls recorded for this task."
    >
      {llmCalls.length === 0 ? null : (
        <CallsTable llmCalls={llmCalls} repo={repo} />
      )}
    </CollapsibleCard>
  );
}

/** The calls as rows. Keyed by timestamp AND index because a run can make several calls within the same second, and a duplicate key would drop all but one of them. */
function CallsTable({ llmCalls, repo }: LlmCallsTableProps) {
  return (
    <table>
      <CallsTableHead />
      <tbody>
        {llmCalls.map((c, i) => (
          <LlmCallRow key={`${c.created_at}-${i}`} call={c} repo={repo} />
        ))}
      </tbody>
    </table>
  );
}

function CallsTableHead() {
  return (
    <thead>
      <tr>
        <th>Model</th>
        <th>Status</th>
        <th>Tokens (in/out)</th>
        <th>Duration</th>
        <th>Time</th>
      </tr>
    </thead>
  );
}

function LlmCallRow({ call, repo }: LlmCallProps) {
  return (
    <tr>
      <td className={styles.mono}>{call.model}</td>
      <td>
        <CallStatusCell call={call} repo={repo} />
      </td>
      <td className={styles.mono}>
        {Number(call.input_tokens).toLocaleString()} /{" "}
        {Number(call.output_tokens).toLocaleString()}
      </td>
      <td className={styles.mono}>{formatCallDuration(call.duration_ms)}</td>
      <td className="meta">
        {/* created_at permits null but every row from runner carries one */}
        {call.created_at ? <TimeAgo date={call.created_at} /> : "—"}
      </td>
    </tr>
  );
}

function CallStatusCell({ call, repo }: LlmCallProps) {
  if (call.status !== "failed") {
    return <StatusPill label="Success" tone="ok" />;
  }

  return (
    <>
      <span title={call.error ?? undefined}>
        <StatusPill label="Failed" tone="err" />
      </span>
      {call.error && (
        <div className={`meta ${styles.callError}`}>
          <Linkified text={call.error} repo={repo} />
        </div>
      )}
    </>
  );
}

function formatCallDuration(
  durationMs: TaskRuntimeLlmCall["duration_ms"],
): string {
  return durationMs ? `${(Number(durationMs) / 1000).toFixed(1)}s` : "—";
}
