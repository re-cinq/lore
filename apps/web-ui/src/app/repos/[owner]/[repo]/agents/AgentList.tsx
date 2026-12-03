import type { CSSProperties } from "react";
import type { AgentDefinition } from "@/lib/agents-mirror";
import type { AgentUsage, DefinitionActivity } from "@/lib/agents-api";
import { activityLine } from "@/lib/agent-activity-line";
import ActionsCell, { type RemoveOverride } from "./ActionsCell";
import {
  resolveEffectiveImage,
  rowCells,
  type AgentWithLayer,
  type EffectiveImage,
} from "./agent-row-cells";
import styles from "./agents.module.css";

interface AgentListProps {
  /** Repo base path for Edit links; null renders org-catalog (/agents). */
  base: string | null;
  agents: AgentWithLayer[];
  /** Repo-level base image from lore.repos.settings.base_image, when on a repo's Agents tab. */
  baseImage?: string | null;
  /** Org-default image per agent name, so a repo variant overriding another field can still be distinguished from an agent image override. */
  orgImages?: Record<string, string | null>;
  /** Blueprint refs; null when endpoint unreachable (renders unknown). */
  usage?: AgentUsage | null;
  /** Each definition's last 30 days on this repository's runs; null when the endpoint is unreachable (renders unknown). */
  activity?: Partial<Record<string, DefinitionActivity>> | null;
  /** With base null: link to global org editor (/agents/edit/[name]). */
  orgEditable?: boolean;
  /** Drops a repo override so the org default resolves again; omitted where there is no repo to remove one from. */
  remove?: RemoveOverride;
}

/** Agent definitions table; org vs project labeling (editing on dedicated pages). */
export default function AgentList(props: AgentListProps) {
  const { base, agents, orgEditable = false } = props;

  return (
    <div>
      <ScopeHint base={base} orgEditable={orgEditable} />
      {agents.length === 0 ? (
        <EmptyDefinitions />
      ) : (
        <AgentTable {...props} showEdit={base !== null || orgEditable} />
      )}
    </div>
  );
}

/** Nothing resolved for this repo — neither an org default nor an override, which is a configuration state rather than an error. */
function EmptyDefinitions() {
  return (
    <div className={`empty-state ${styles.emptyLeft}`}>
      <p>No agent definitions resolved for this repo.</p>
    </div>
  );
}

/** Editing is a per-repo act everywhere except the org catalog, so where you are decides what an edit means. */
function ScopeHint({
  base,
  orgEditable,
}: {
  base: string | null;
  orgEditable: boolean;
}) {
  if (base !== null) {
    return <RepoScopeHint />;
  }

  if (orgEditable) {
    return <OrgEditableHint />;
  }

  return (
    <p className={styles.hint}>
      The org-default catalog every repo inherits. Editing is a per-repo act —
      open a repo&apos;s Agents tab to override a definition there.
    </p>
  );
}

interface AgentTableProps extends Pick<
  AgentListProps,
  | "base"
  | "agents"
  | "baseImage"
  | "orgImages"
  | "usage"
  | "activity"
  | "remove"
> {
  showEdit: boolean;
}

/** The trailing edit column exists only where editing is possible, rather than rendering a disabled control — a column of dead links says less than no column. */
function AgentTable(props: AgentTableProps) {
  return (
    <div className={styles.tableWrap}>
      <table>
        <TableHead showEdit={props.showEdit} />
        <AgentRows {...props} />
      </table>
    </div>
  );
}

/** On a repo's own tab: an edit here forks the org default into a project definition, and later edits update that fork rather than the org's copy. */
function RepoScopeHint() {
  return (
    <p className={styles.hint}>
      Per-repo agent definitions. An <strong>org</strong> definition is the
      organisation default; editing one creates a <strong>project</strong>{" "}
      definition for this repo, and later edits update that project definition.
      Removing a <strong>project</strong> definition restores the org default.
    </p>
  );
}

/** In the org catalog with edit rights: a save here moves every repo that has not overridden the definition, which is worth saying before someone saves. */
function OrgEditableHint() {
  return (
    <p className={styles.hint}>
      The org-default catalog every repo inherits. Editing here updates the
      organisation default for every repo without its own override; a
      repo&apos;s Agents tab still overrides per repo.
    </p>
  );
}

function TableHead({ showEdit }: { showEdit: boolean }) {
  return (
    <thead>
      <tr>
        <th>Name</th>
        <th>Scope</th>
        <th>Model</th>
        <th>Timeout</th>
        <th>Mode</th>
        <th>Used by</th>
        <th>Last 30 days</th>
        {showEdit && <th></th>}
      </tr>
    </thead>
  );
}

/** One row per resolved definition, in the order the caller resolved them. */
function AgentRows(props: AgentTableProps) {
  const { base, agents, usage, activity, showEdit } = props;
  const remove = base === null ? undefined : props.remove;

  return (
    <tbody>
      {agents.map((agent) => (
        <AgentRow
          key={agent.name}
          agent={agent}
          effectiveImage={rowEffectiveImage(agent, props)}
          usage={usage ?? null}
          activity={activityLine(activity ?? null, agent.name, usage ?? null)}
          editHref={showEdit ? editHref(base, agent.name) : null}
          remove={remove}
        />
      ))}
    </tbody>
  );
}

function rowEffectiveImage(
  agent: AgentWithLayer,
  { base, baseImage = null, orgImages }: AgentTableProps,
): EffectiveImage | null {
  return base === null
    ? null
    : resolveEffectiveImage(agent, baseImage, orgImages);
}

interface AgentRowProps {
  agent: AgentWithLayer;
  effectiveImage: EffectiveImage | null;
  usage: AgentUsage | null;
  activity: string;
  editHref: string | null;
  remove?: RemoveOverride;
}

function AgentRow(props: AgentRowProps) {
  const { agent, effectiveImage, usage, activity, editHref, remove } = props;
  const { use, mode } = rowCells(agent, usage);
  const isProject = agent.project_id != null && agent.project_id !== "";

  return (
    <tr>
      <NameCell name={agent.name} effectiveImage={effectiveImage} />
      <AgentConfigCells agent={agent} mode={mode} isProject={isProject} />
      <UsageCell name={agent.name} cell={use} />
      <ActivityCell name={agent.name} line={activity} />
      <ActionsCell
        href={editHref}
        name={agent.name}
        isProject={isProject}
        packManaged={agent.pack_managed}
        remove={remove}
      />
    </tr>
  );
}

function NameCell({
  name,
  effectiveImage,
}: {
  name: string;
  effectiveImage: EffectiveImage | null;
}) {
  return (
    <td className={styles.name}>
      {name}
      <EffectiveImageLabel effectiveImage={effectiveImage} />
    </td>
  );
}

function editHref(base: string | null, name: string): string {
  return base !== null
    ? `${base}/agents/${encodeURIComponent(name)}/edit`
    : `/agents/edit/${encodeURIComponent(name)}`;
}

interface AgentConfigCellsProps {
  agent: AgentDefinition;
  mode: string;
  isProject: boolean;
}

/** What the definition is configured AS: its scope, model, timeout and dispatch mode. Blank fields read as "(inherit)" rather than as nothing chosen. */
function AgentConfigCells({ agent, mode, isProject }: AgentConfigCellsProps) {
  return (
    <>
      <td>
        <ScopePill isProject={isProject} />
      </td>
      <td className={styles.detail}>{agent.model ?? "(inherit)"}</td>
      <td className={styles.detail}>{agent.timeout_minutes ?? "–"}m</td>
      <td className={styles.detail} data-testid={`mode-${agent.name}`}>
        {mode}
      </td>
    </>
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
}: {
  effectiveImage: EffectiveImage | null;
}) {
  if (!effectiveImage) {
    return null;
  }

  return (
    <span className={styles.imageLabel}>
      <span>{effectiveImage.image}</span>
      <span className={styles.imageLayer}>{effectiveImage.layer}</span>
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
