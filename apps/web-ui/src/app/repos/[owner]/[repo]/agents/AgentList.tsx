import type {
  AgentUsage,
  DefinitionActivity,
  RepoPack,
} from "@/lib/agents-api";
import { activityLine } from "@/lib/agent-activity-line";
import AgentRow from "./AgentRow";

export { ScopePill } from "./AgentRow";
import type { RemoveOverride } from "./ActionsCell";
import {
  resolveEffectiveImage,
  type AgentWithLayer,
  type EffectiveImage,
} from "./agent-row-cells";
import styles from "./agents.module.css";

interface AgentListProps {
  /** Repo base path for Edit links. */
  base: string;
  agents: AgentWithLayer[];
  /** Repo-level base image from lore.repos.settings.base_image, when on a repo's Agents tab. */
  baseImage?: string | null;
  /** Org-default image per agent name, so a repo variant overriding another field can still be distinguished from an agent image override. */
  orgImages?: Record<string, string | null>;
  /** Blueprint refs; null when endpoint unreachable (renders unknown). */
  usage?: AgentUsage | null;
  /** Each definition's last 30 days on this repository's runs; null when the endpoint is unreachable (renders unknown). */
  activity?: Partial<Record<string, DefinitionActivity>> | null;
  /** Drops a repo override so the org default resolves again; omitted where there is no repo to remove one from. */
  remove?: RemoveOverride;
  /** Where each value of each agent comes from, by agent name, from the repository's pack. */
  sources?: Record<string, RepoPack["agents"][number]["sources"]>;
}

/** Agent definitions table; org vs project labeling (editing on dedicated pages). */
export default function AgentList(props: AgentListProps) {
  const { agents } = props;

  return (
    <div>
      <RepoScopeHint />
      {agents.length === 0 ? <EmptyDefinitions /> : <AgentTable {...props} />}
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

type AgentTableProps = Pick<
  AgentListProps,
  | "base"
  | "agents"
  | "baseImage"
  | "orgImages"
  | "usage"
  | "activity"
  | "remove"
  | "sources"
>;

function AgentTable(props: AgentTableProps) {
  return (
    <div className={styles.tableWrap}>
      <table>
        <TableHead />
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

function TableHead() {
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
        <th></th>
      </tr>
    </thead>
  );
}

/** One row per resolved definition, in the order the caller resolved them. */
function AgentRows(props: AgentTableProps) {
  const { base, agents, usage, activity, sources, remove } = props;

  return (
    <tbody>
      {agents.map((agent) => (
        <AgentRow
          key={agent.name}
          agent={agent}
          sources={sources?.[agent.name]}
          effectiveImage={rowEffectiveImage(agent, props)}
          usage={usage ?? null}
          activity={activityLine(activity ?? null, agent.name, usage ?? null)}
          editHref={editHref(base, agent.name)}
          remove={remove}
        />
      ))}
    </tbody>
  );
}

function rowEffectiveImage(
  agent: AgentWithLayer,
  { baseImage = null, orgImages }: AgentTableProps,
): EffectiveImage | null {
  return resolveEffectiveImage(agent, baseImage, orgImages);
}

function editHref(base: string, name: string): string {
  return `${base}/agents/${encodeURIComponent(name)}/edit`;
}
