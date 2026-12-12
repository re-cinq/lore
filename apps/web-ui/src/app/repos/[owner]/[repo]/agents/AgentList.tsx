import type {
  AgentUsage,
  DefinitionActivity,
  RepoPack,
} from "@/lib/agents-api";
import { activityLine } from "@/lib/agent-activity-line";
import AgentRow from "./AgentRow";

export { ScopePill } from "./AgentRow";
import {
  resolveEffectiveImage,
  type AgentWithLayer,
  type EffectiveImage,
} from "./agent-row-cells";
import styles from "./agents.module.css";

interface AgentListProps {
  agents: AgentWithLayer[];
  /** Repo-level base image from lore.repos.settings.base_image, when on a repo's Agents tab. */
  baseImage?: string | null;
  /** Org-default image per agent name, so a repo variant overriding another field can still be distinguished from an agent image override. */
  orgImages?: Record<string, string | null>;
  /** Blueprint refs; null when endpoint unreachable (renders unknown). */
  usage?: AgentUsage | null;
  /** Each definition's last 30 days on this repository's runs; null when the endpoint is unreachable (renders unknown). */
  activity?: Partial<Record<string, DefinitionActivity>> | null;
  /** Where each value of each agent comes from, by agent name, from the repository's pack. */
  sources?: Record<string, RepoPack["agents"][number]["sources"]>;
}

/** Agent definitions table; org vs project labeling. */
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
  "agents" | "baseImage" | "orgImages" | "usage" | "activity" | "sources"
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

/** On a repo's own tab: a project definition is the repository's own file in .lore/agents/, which overrides the org default for this repo. */
function RepoScopeHint() {
  return (
    <p className={styles.hint}>
      Per-repo agent definitions. An <strong>org</strong> definition is the
      organisation default; a <strong>project</strong> definition is this
      repository&apos;s own, from a file in its <code>.lore/agents/</code>{" "}
      folder. Change one by merging that file to the default branch.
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
      </tr>
    </thead>
  );
}

/** One row per resolved definition, in the order the caller resolved them. */
function AgentRows(props: AgentTableProps) {
  const { agents, usage, activity, sources } = props;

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
