// The implementation loop on the external floor (ADR-049): how a ticket the tick has minted a task for becomes a run there, and how the tick asks whether a repository already has one open.
import type { FloorClient, RunView, VisitView } from "@re-cinq/floor-client";
import { errorMessage } from "../../lib/error-classify.js";
import {
  eventStart,
  fileItem,
  gitItem,
  valueItem,
} from "../../outbound/floor/floor-items.js";
import { issueOfImplementationLoopBranch } from "../../domain/subject-keys.js";
import { startValueOf } from "../../outbound/floor/run-start-items.js";
import type { FloorRuns, RunsOf } from "../../outbound/project/runs/runs.js";
import type { StartedTicket } from "./implementation-loop-tick.js";
import type { OpenPr } from "./resume-branch.js";

export const LOOP_LINE = "implementation-loop";

/** What every ticket run was keyed on before a ticket had a key of its own: one open run per repository. Runs open at deploy still carry it. */
const LEGACY_TICKETS_BACKLOG = "tickets";

const TICKET_BACKLOG = "ticket-";

/** What a backlog ticket's run is keyed on: its issue, so the floor's unique subject index guards one open run per ticket. */
export function ticketBacklog(issueNumber: number): string {
  return `${TICKET_BACKLOG}${issueNumber}`;
}

const PLAN_TASK_BACKLOG = "spec-task-";

/** What a plan's task is keyed on instead: itself. Its run goes beside the backlog's, so it neither waits for the repository's ticket nor holds the next one back. */
export function planTaskBacklog(taskId: string): string {
  return `${PLAN_TASK_BACKLOG}${taskId}`;
}

export function isPlanTaskBacklog(backlog: string | undefined): boolean {
  return backlog?.startsWith(PLAN_TASK_BACKLOG) ?? false;
}

export interface LoopFloor {
  runsOf: RunsOf;
  blobs: Pick<FloorClient["blobs"], "put">;
}

export interface FloorTicketDeps {
  floor: LoopFloor;
  /** Takes the pending task for the floor; false when something else claimed it first. */
  claim(taskId: string): Promise<boolean>;
  ensureBranch(repo: string, branch: string): Promise<void>;
  failTask(taskId: string, reason: string): Promise<void>;
}

/** Claims the ticket's task and starts its run. A start that fails has to fail the task itself: claimed and left running, the ticket would be guarded as in flight and never picked again. */
export async function startTicketOnFloor(
  deps: FloorTicketDeps,
  ticket: StartedTicket,
): Promise<void> {
  if (!(await deps.claim(ticket.taskId))) {
    return;
  }

  try {
    await deps.ensureBranch(ticket.repo, ticket.branch);
    await startLoopRun(deps.floor, ticketRunStart(ticket));
  } catch (err) {
    await deps.failTask(
      ticket.taskId,
      `the ticket could not be started on the floor: ${errorMessage(err)}`,
    );
    throw err;
  }
}

function ticketRunStart(ticket: StartedTicket): LoopRunStart {
  return { ...ticket, backlog: ticketBacklog(ticket.issue.number) };
}

/** What a loop run is started for: a backlog ticket, or a plan's task. */
export interface LoopRunStart {
  repo: string;
  taskId: string;
  branch: string;
  /** A plan's task that was never filed as an issue has a title and no number. */
  issue: { title: string; number?: number };
  /** The work as the agents read it. */
  description: string;
  /** The value the run is keyed on. */
  backlog: string;
  /** The pull request the branch already has, a start item so the run page shows it before its open-pr node finds it again. */
  openPr?: OpenPr | null;
  /** The node the run starts at; left out, the line's entry. An upkeep run of a settled pull request starts at `sync-pr`. */
  entry?: string;
  /** GitHub's id of the person who queued the ticket, the run's starter; null starts it as an event that names no one, which the floor cancels as below write. */
  ownerId: number | null;
}

export async function startLoopRun(
  floor: LoopFloor,
  start: LoopRunStart,
): Promise<void> {
  const stored = await floor.blobs.put(
    new TextEncoder().encode(start.description),
    "text/markdown",
  );

  const runs = await floor.runsOf(start.repo);

  await runs.start(LOOP_LINE, {
    startItems: loopStartItems(start, stored.hash),
    ...(start.entry ? { entry: start.entry } : {}),
  });
}

function loopStartItems(
  { repo, branch, taskId, issue, backlog, openPr, ownerId }: LoopRunStart,
  ticketHash: string,
) {
  return {
    repo: gitItem(repo, branch),
    backlog: valueItem(backlog),
    task_id: valueItem(taskId),
    ticket: fileItem(ticketHash),
    issue_title: valueItem(issue.title),
    ...eventStart(ownerId ?? undefined),
    ...(issue.number ? { issue_number: valueItem(issue.number) } : {}),
    ...(openPr ? { pr_url: valueItem(openPr.url) } : {}),
  };
}

/** Whether a run is a backlog ticket's, under either key: its issue's, or the one every ticket run shared before. An upkeep run and a plan's task are not. */
export function isTicketRun(run: RunView): boolean {
  const backlog = startValueOf(run, "backlog");

  return (
    backlog === LEGACY_TICKETS_BACKLOG ||
    (backlog?.startsWith(TICKET_BACKLOG) ?? false)
  );
}

/** The repository's open ticket runs, over every page of the floor's list: what keeps the tick from starting more than `implementation_loop.max_parallel`. */
export async function openFloorTicketRuns(
  runs: Pick<FloorRuns, "every">,
): Promise<RunView[]> {
  const openRuns = await runs.every({ line: LOOP_LINE, open: true });

  return openRuns.filter(isTicketRun);
}

const MERGE_WAIT_NODE = "await-pr";

/** The open ticket runs that hold a `max_parallel` slot: a run waiting at await-pr for its merge on a head that is ready to merge holds none (its pull request still counts toward max_open_prs); one waiting on a head that is not green keeps its slot. */
export async function slotHoldingTicketRuns(
  floor: {
    runs: Pick<FloorRuns, "every">;
    visits: (runId: string) => Promise<VisitView[]>;
  },
  headGreen: (run: RunView, visits: VisitView[]) => Promise<boolean>,
): Promise<RunView[]> {
  const openRuns = await openFloorTicketRuns(floor.runs);
  const waitingForMerge = await Promise.all(
    openRuns.map(async (run) => {
      const visits = await floor.visits(run.id);

      return (
        visits.findLast((visit) => visit.finishedAt === null)?.nodeId ===
          MERGE_WAIT_NODE && (await headGreen(run, visits))
      );
    }),
  );

  return openRuns.filter((_run, index) => !waitingForMerge[index]);
}

/** The issue an open ticket run works on, or null for a run that names none, such as one keyed `backlog:tickets`. */
export function ticketRunIssue(run: RunView): number | null {
  const issue = Number(startValueOf(run, "issue_number"));

  return Number.isInteger(issue) && issue > 0 ? issue : null;
}

/** The issue of each open ticket run both engines hold for a repository: a run Lore's own Floor started before the cutover is read from its branch, null when that is no ticket branch, beside the floor's runs. */
export function openTicketRunIssues(
  legacy: { branch: string | null } | null,
  floorRuns: RunView[],
): (number | null)[] {
  const legacyIssues = legacy
    ? [issueOfImplementationLoopBranch(legacy.branch ?? "")]
    : [];

  return [...legacyIssues, ...floorRuns.map(ticketRunIssue)];
}

/** The open run of one ticket, or null: how a named ticket already running is told from one that can start. */
export async function openRunOfTicket(
  runs: Pick<FloorRuns, "every">,
  issueNumber: number,
): Promise<{ id: string } | null> {
  const run = (await openFloorTicketRuns(runs)).find(
    (open) => startValueOf(open, "issue_number") === String(issueNumber),
  );

  return run ? { id: run.id } : null;
}
