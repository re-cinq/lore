import type { ReactNode } from "react";
import { Alert } from "@/components/Alert";
import Link from "next/link";
import ReadmeBox from "./ReadmeBox";
import EnrollmentSection from "@/components/EnrollmentSection";
import EventRow, { EventsTableHead } from "./events/EventRow";
import { type RepoEvent } from "./events/pagination";
import { type Check } from "@/lib/enrollment";
import type { WorkflowUpdateStatus } from "@/lib/workflow-update-status";
import { formatRelativeTime } from "@/lib/assembly-run-presenter";
import { formatEnumLabel } from "@/lib/enum-label";
import { taskStatusTone } from "@/components/task-status-tone";
import { StatusPill } from "@/components/StatusPill";
import { conventionFileRole } from "./convention-file-role";
import styles from "./RepoOverviewView.module.css";
import Panel, { PanelTable } from "@/components/Panel";
import PRStatusBadgePanel from "@/app/assembly-runs/PRStatusBadgePanel";

export interface RepoReadme {
  markdown: string;
  rawBaseUrl: string;
  htmlUrl: string;
}

export interface RecentTask {
  id: string | number;
  description: string;
  status: string;
  agent_id?: string | null;
  pr_url?: string | null;
  created_at: string | Date;
}

export interface RepoOverviewViewProps {
  owner: string;
  repo: string;
  readme: RepoReadme | null;
  enrollmentChecks: Check[];
  trustLevel: string;
  tasksWeek: number;
  /** Chunks indexed for the repo; 0 when the summary could not be read. */
  chunkCount: number;
  /** The convention files (CLAUDE.md, AGENTS.md, rules) ingested for the repo. */
  conventionFiles: string[];
  recentTasks: RecentTask[];
  /** The 10 most recent event-bus rows for this repo (newest first). */
  latestEvents: RepoEvent[];
  /** Server action wired to the enrollment re-onboard button ("actions up"). */
  reonboardAction: () => Promise<{ error?: string } | void>;
  /** Server action wired to the enrollment webhook "set up" button. */
  setupWebhookAction: () => Promise<{ error?: string } | void>;
  /** Server action behind **Update workflows**; absent when the page does not offer it (#4340). */
  updateWorkflowsAction?: () => Promise<{ error?: string } | void>;
  /** Where the workflow update stands; null when the page does not offer the update or could not read it (#4340). */
  workflowUpdateStatus?: WorkflowUpdateStatus | null;
}

/** Repo overview: pure render with reonboardAction callback (no data access). */
export default function RepoOverviewView(props: RepoOverviewViewProps) {
  const { owner, repo, readme } = props;

  return (
    <div className={styles.page}>
      <Enrollment {...props} />
      <StatTiles {...props} />
      <WorkColumns {...props} />
      {readme && <ReadmeBox {...readme} />}
      <LatestEvents
        owner={owner}
        repo={repo}
        latestEvents={props.latestEvents}
      />
    </div>
  );
}

/** The enrolment checks with the actions the page can take on them. */
function Enrollment(props: RepoOverviewViewProps) {
  return (
    <EnrollmentSection
      checks={props.enrollmentChecks}
      reonboardAction={props.reonboardAction}
      setupWebhookAction={props.setupWebhookAction}
      updateWorkflowsAction={props.updateWorkflowsAction}
      workflowUpdateStatus={props.workflowUpdateStatus}
    />
  );
}

/** What the repo has been doing beside what its agents are told. */
function WorkColumns(props: RepoOverviewViewProps) {
  const { owner, repo } = props;

  return (
    <div className={styles.columns}>
      <RecentTasks owner={owner} repo={repo} recentTasks={props.recentTasks} />
      <ContextFiles owner={owner} repo={repo} files={props.conventionFiles} />
    </div>
  );
}

type RepoLinkProps = Pick<RepoOverviewViewProps, "owner" | "repo">;

type StatProps = RepoLinkProps &
  Pick<RepoOverviewViewProps, "trustLevel" | "tasksWeek" | "chunkCount">;

/** The week's tasks, the indexed chunks and how far the repo is trusted — the first figures a reader takes in. */
function StatTiles(props: StatProps) {
  const settings = `/repos/${props.owner}/${props.repo}/settings`;

  return (
    <section className={styles.stats} aria-label="Activity">
      <Stat label="Tasks (7d)" value={props.tasksWeek} lead />
      <Stat label="Indexed chunks" value={props.chunkCount.toLocaleString()} />
      <Stat
        label="Trust"
        value={props.trustLevel}
        aside={<Link href={settings}>configure →</Link>}
      />
    </section>
  );
}

interface StatTileProps {
  label: string;
  value: ReactNode;
  /** The headline figure, drawn on the brand's filled tile. */
  lead?: boolean;
  aside?: ReactNode;
}

function Stat({ label, value, lead, aside }: StatTileProps) {
  return (
    <div className={lead ? `${styles.stat} ${styles.statLead}` : styles.stat}>
      <span className={styles.statLabel}>{label}</span>
      <span className={styles.statValue}>{value}</span>
      {aside && <span className={styles.statAside}>{aside}</span>}
    </div>
  );
}

type RecentTasksProps = RepoLinkProps &
  Pick<RepoOverviewViewProps, "recentTasks">;

function RecentTasks({ owner, repo, recentTasks }: RecentTasksProps) {
  const runs = `/assembly-runs?repo=${owner}/${repo}`;

  return (
    <Panel
      title="Recent tasks"
      link={{ href: runs, text: "All runs →" }}
      className={styles.mainPanel}
    >
      {recentTasks.length === 0 ? (
        <Alert variant="secondary">No tasks yet.</Alert>
      ) : (
        <TaskList tasks={recentTasks} />
      )}
    </Panel>
  );
}

function TaskList({ tasks }: { tasks: RecentTask[] }) {
  return (
    <ul className={styles.taskList}>
      {tasks.map((t) => (
        <TaskRow key={String(t.id)} task={t} />
      ))}
    </ul>
  );
}

/** One task row, its cells on the list's shared columns so every status, pull request and time lines up down the list. The title links to the task's run, which the run page resolves from the task id; the stylesheet clamps it to two lines and the full text is on hover. */
function TaskRow({ task }: { task: RecentTask }) {
  return (
    <li className={styles.taskRow}>
      <Link
        href={`/assembly-runs/${task.id}`}
        className={styles.taskTitle}
        title={task.description}
      >
        {task.description}
      </Link>
      <TaskStatus status={task.status} />
      <PrCell taskId={String(task.id)} url={task.pr_url} />
      <StartedAt date={task.created_at} />
    </li>
  );
}

/** In a cell of its own, so the pill keeps its width instead of stretching to the column's. */
function TaskStatus({ status }: Pick<RecentTask, "status">) {
  return (
    <span className={styles.taskStatus}>
      <StatusPill
        label={formatEnumLabel(status)}
        tone={taskStatusTone(status)}
      />
    </span>
  );
}

type PrCellProps = { taskId: string; url: RecentTask["pr_url"] };

/** The pull request's number and state; an empty cell for a task that opened none, so the columns hold. */
function PrCell({ taskId, url }: PrCellProps) {
  return (
    <span className={styles.taskPr}>
      {url && (
        <>
          <a href={url} target="_blank" rel="noreferrer">
            {prLabel(url)}
          </a>
          <PRStatusBadgePanel taskId={taskId} />
        </>
      )}
    </span>
  );
}

function prLabel(url: string): string {
  const number = /\/pull\/(\d+)/.exec(url)?.[1];

  return number ? `PR #${number}` : "PR";
}

/** How long ago the task started, the exact time on hover. */
function StartedAt({ date }: { date: RecentTask["created_at"] }) {
  const iso = new Date(date).toISOString();

  return (
    <time
      className={`meta ${styles.taskWhen}`}
      dateTime={iso}
      title={new Date(iso).toLocaleString()}
      suppressHydrationWarning
    >
      {formatRelativeTime(iso)}
    </time>
  );
}

/** The convention files Lore ingested — what every agent working here is told first. */
function ContextFiles({
  owner,
  repo,
  files,
}: RepoLinkProps & { files: string[] }) {
  return (
    <Panel
      title="Context files"
      link={{ href: `/repos/${owner}/${repo}/context`, text: "Context →" }}
      className={styles.sidePanel}
      soft
    >
      {files.length === 0 ? (
        <p className="meta">No convention files ingested yet.</p>
      ) : (
        <FileList owner={owner} repo={repo} files={files} />
      )}
    </Panel>
  );
}

type FileListProps = RepoLinkProps & { files: string[] };

/** Each file opens its page on the Context tab, under a line saying what it does for an agent. */
function FileList({ owner, repo, files }: FileListProps) {
  return (
    <ul className={styles.fileList}>
      {files.map((path) => (
        <li key={path} className={styles.file}>
          <Link
            href={`/repos/${owner}/${repo}/context/${encodeURIComponent(path)}`}
            className={styles.filePath}
          >
            {path}
          </Link>
          <span className={styles.fileRole}>{conventionFileRole(path)}</span>
        </li>
      ))}
    </ul>
  );
}

function LatestEvents({
  owner,
  repo,
  latestEvents,
}: RepoLinkProps & Pick<RepoOverviewViewProps, "latestEvents">) {
  return (
    <Panel
      title="Latest events"
      link={{ href: `/repos/${owner}/${repo}/events`, text: "Show all →" }}
    >
      <EventsTable events={latestEvents} />
    </Panel>
  );
}

/** The most recent events, or a note that there are none. */
function EventsTable({
  events,
}: {
  events: RepoOverviewViewProps["latestEvents"];
}) {
  if (events.length === 0) {
    return <Alert variant="secondary">No events yet.</Alert>;
  }

  return (
    <PanelTable>
      <table>
        <EventsTableHead />
        <tbody>{events.map(eventRow)}</tbody>
      </table>
    </PanelTable>
  );
}

function eventRow(event: RepoEvent) {
  return <EventRow key={event.id} event={event} />;
}
