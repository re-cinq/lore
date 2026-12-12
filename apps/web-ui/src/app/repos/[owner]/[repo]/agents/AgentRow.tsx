import type { CSSProperties } from "react";
import type { AgentUsage } from "@/lib/agents-api";
import AgentValueSources from "./AgentValueSources";
import {
  rowCells,
  type AgentWithLayer,
  type EffectiveImage,
} from "./agent-row-cells";
import SourceMark, { type AgentSource } from "./SourceMark";
import styles from "./agents.module.css";

type AgentSources = Record<string, AgentSource>;

interface AgentRowProps {
  agent: AgentWithLayer;
  effectiveImage: EffectiveImage | null;
  usage: AgentUsage | null;
  activity: string;
  sources?: AgentSources;
}

/** One definition: what it is configured as and how it is used. */
export default function AgentRow(props: AgentRowProps) {
  return (
    <tr>
      <AgentCells {...props} />
    </tr>
  );
}

function AgentCells(props: AgentRowProps) {
  const { agent, effectiveImage, usage, activity, sources } = props;
  const { use, mode } = rowCells(agent, usage);

  return (
    <>
      <NameCell
        name={agent.name}
        effectiveImage={effectiveImage}
        sources={sources}
      />
      <AgentConfigCells agent={agent} mode={mode} sources={sources} />
      <UsageCell name={agent.name} cell={use} />
      <ActivityCell name={agent.name} line={activity} />
    </>
  );
}

function NameCell({
  name,
  effectiveImage,
  sources,
}: {
  name: string;
  effectiveImage: EffectiveImage | null;
  sources: AgentSources | undefined;
}) {
  return (
    <td className={styles.name}>
      {name}
      <EffectiveImageLabel
        effectiveImage={effectiveImage}
        source={sources?.image}
      />
      <AgentValueSources sources={sources} />
    </td>
  );
}

interface AgentConfigCellsProps {
  agent: AgentWithLayer;
  mode: string;
  sources?: AgentSources;
}

/** What the definition is configured AS: its scope, model, timeout and dispatch mode. Blank fields read as "(inherit)" rather than as nothing chosen. */
function AgentConfigCells({ agent, mode, sources }: AgentConfigCellsProps) {
  return (
    <>
      <td>
        <ScopePill isProject={isProjectAgent(agent)} />
      </td>
      <ModelCell agent={agent} sources={sources} />
      <td className={styles.detail}>
        {agent.timeout_minutes ?? "–"}m
        <SourceMark source={sources?.timeout_minutes} />
      </td>
      <td className={styles.detail} data-testid={`mode-${agent.name}`}>
        {mode}
      </td>
    </>
  );
}

function isProjectAgent(agent: AgentWithLayer): boolean {
  return agent.project_id != null && agent.project_id !== "";
}

function ModelCell({
  agent,
  sources,
}: Pick<AgentConfigCellsProps, "agent" | "sources">) {
  return (
    <td className={styles.detail}>
      {agent.model ?? "(inherit)"}
      <SourceMark source={sources?.model} />
      <FallbackModelLabel
        model={agent.model_fallback}
        source={sources?.model_fallback}
      />
    </td>
  );
}

/** The model a failed run restarts on, under the model; an agent that names none shows nothing. */
function FallbackModelLabel({
  model,
  source,
}: {
  model: string | null;
  source: AgentSource | undefined;
}) {
  if (!model) {
    return null;
  }

  return (
    <span className={styles.imageLabel}>
      {`falls back to ${model}`}
      <SourceMark source={source} />
    </span>
  );
}

/** The usage cell. It carries a flag saying the value is BAD news — a dormant definition — which the class turns into something a reader scans for rather than reads. */
function UsageCell({
  name,
  cell,
}: {
  name: string;
  cell: { text: string; dormant: boolean };
}) {
  const className = `${styles.detail} ${cell.dormant ? styles.detailDormant : ""}`;

  return (
    <td className={className} data-testid={`usage-${name}`}>
      {cell.text}
    </td>
  );
}

/** The definition's last 30 days on this repository's runs, as one line. */
function ActivityCell({ name, line }: { name: string; line: string }) {
  return (
    <td className={styles.detail} data-testid={`activity-${name}`}>
      {line}
    </td>
  );
}

/** Shows the effective execution image and its resolution layer beneath the agent name, when resolved. */
function EffectiveImageLabel({
  effectiveImage,
  source,
}: {
  effectiveImage: EffectiveImage | null;
  source: AgentSource | undefined;
}) {
  if (!effectiveImage) {
    return null;
  }

  return (
    <span className={styles.imageLabel}>
      <span>{effectiveImage.image}</span>
      <span className={styles.imageLayer}>{effectiveImage.layer}</span>
      <SourceMark source={source} />
    </span>
  );
}

export function ScopePill({ isProject }: { isProject: boolean }) {
  return (
    <span
      className="status-pill"
      style={
        {
          "--pill-color": isProject ? "var(--accent)" : "var(--text-muted)",
        } as CSSProperties
      }
    >
      {isProject ? "project" : "org"}
    </span>
  );
}
