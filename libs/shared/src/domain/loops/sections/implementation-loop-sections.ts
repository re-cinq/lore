// The implementation loop in the sections every loop answers (specs/implementation-loop FR9/FR10): its tickets, read from the repository's priority issues, the loop's tasks and the runs those tasks belong to.
import {
  heldBacklog,
  orderBacklog,
  type RankingCriterion,
} from "../../backlog/select-next-issue.js";
import type { IssueRef } from "../../issue-ref.js";
import {
  readTogether,
  recentWindow,
  type LoopSections,
  type SectionLimits,
} from "../loop-sections.js";
import {
  readOpenBlockers,
  readOpenPrBranches,
  type BlockerReads,
} from "./implementation-loop-issues.js";
import {
  guardsIssue,
  isAwaitingMerge,
  isCurrentTask,
  taskTicket,
  waitingTicket,
  type LoopRunRow,
  type LoopTaskRow,
  type NodeRow,
  type Ticket,
} from "./implementation-loop-ticket.js";

/** How many settled tickets Recently addressed gathers when the page names no count. */
const RECENT_LIMIT = 10;

/** The loop's tasks a board reads: the newest ones, and the newest of every open issue the board shows, however old. */
export interface LoopTasksQuery {
  openIssueNumbers: readonly number[];
  /** How many settled tickets Recently addressed gathers. */
  recentLimit: number;
}

/** The run each task belongs to, and the node visits of every such run. */
export interface RunIndex {
  runByTask: ReadonlyMap<string, LoopRunRow>;
  nodeRows: readonly NodeRow[];
}

/** What the implementation loop's sections are read from, bound to the repository by the caller. */
export interface ImplementationLoopReads {
  /** How the repository ranks its queue; absent for the default order. */
  criteria?: RankingCriterion[];
  /** Every open issue that carries a priority label: queued, parked, or a picked ticket's. */
  openIssues(): Promise<readonly IssueRef[]>;
  loopTasks(query: LoopTasksQuery): Promise<LoopTaskRow[]>;
  issues: BlockerReads;
  /** The head branches of the repository's open pull requests that are no drafts. */
  openPullBranches(): Promise<readonly string[]>;
  /** Every open ticket run, one per ticket being worked. */
  currentRunIds(): Promise<string[]>;
  runIndex(taskRows: readonly LoopTaskRow[]): Promise<RunIndex>;
}

/** The implementation loop in the shared loop sections: Current, every ticket a task or a live run is working; Backlog, the queue in the picker's order; Parked, the open tickets the picker leaves out; Awaiting merge, settled tickets whose loop branch still has an open pull request; Recently addressed, the other settled ones. Beside them, every open ticket run. */
export interface ImplementationLoop extends LoopSections<Ticket> {
  current_run_ids: string[];
}

/** Everything the sections are built from. */
export interface BoardState extends RunIndex {
  recentLimit: number;
  openIssues: readonly IssueRef[];
  /** The open issues the picker takes, in its order. */
  queued: readonly IssueRef[];
  taskRows: readonly LoopTaskRow[];
  /** Open blockers of each queued ticket something blocks. */
  openBlockers: ReadonlyMap<number, number[]>;
  /** Head branches of the open pull requests; read only when a settled task could still hold a queued ticket. */
  openPrBranches: ReadonlySet<string>;
}

/** The issues first, then the loop's tasks for them beside their blockers, then the pull requests a settled task could hold a ticket through, and last the open runs beside the runs of those tasks. */
export async function readImplementationLoop(
  reads: ImplementationLoopReads,
  limits: SectionLimits,
): Promise<ImplementationLoop> {
  const board = await readBoard(reads, recentWindow(limits, RECENT_LIMIT));
  const [currentRunIds, index] = await readTogether(
    () => reads.currentRunIds(),
    () => reads.runIndex(board.taskRows),
  );

  return {
    current_run_ids: currentRunIds,
    ...implementationBuckets({ ...board, ...index }),
  };
}

async function readBoard(
  reads: ImplementationLoopReads,
  recentLimit: number,
): Promise<Omit<BoardState, keyof RunIndex>> {
  const tickets = await readTickets(reads, recentLimit);
  const openPrBranches = await readOpenPrBranches(
    () => reads.openPullBranches(),
    tickets.queued,
    tickets.taskRows,
  );

  return { ...tickets, recentLimit, openPrBranches };
}

/** The open issues in the picker's order, then the loop's tasks for them beside their blockers. */
async function readTickets(
  reads: ImplementationLoopReads,
  recentLimit: number,
) {
  const openIssues = await reads.openIssues();
  const queued = orderBacklog(openIssues, { criteria: reads.criteria });
  const [taskRows, openBlockers] = await readTogether(
    () =>
      reads.loopTasks({
        openIssueNumbers: openIssues.map((i) => i.number),
        recentLimit,
      }),
    () => readOpenBlockers(reads.issues, queued, openIssues),
  );

  return { openIssues, queued, taskRows, openBlockers };
}

export function implementationBuckets(state: BoardState): LoopSections<Ticket> {
  const currentRows = state.taskRows.filter((t) =>
    isCurrentTask(t, state.runByTask),
  );
  const currentIds = new Set(currentRows.map((t) => t.id));
  const parkedIssues = heldBacklog(state.openIssues);
  const parkedIssueNumbers = new Set(parkedIssues.map((issue) => issue.number));

  return {
    current: taskTickets(currentRows, state),
    backlog: queuedTickets(state),
    parked: parkedIssues.map((issue) => waitingTicket(issue, "parked", state)),
    awaiting_merge: awaitingMergeTickets(state, currentIds),
    recent: recentTickets(state, currentIds, parkedIssueNumbers),
  };
}

function taskTickets(
  rows: readonly LoopTaskRow[],
  state: BoardState,
): Ticket[] {
  return rows
    .map((t) => taskTicket(t, state))
    .filter((t): t is Ticket => t !== null);
}

function awaitingMergeTickets(
  state: BoardState,
  currentIds: ReadonlySet<string>,
): Ticket[] {
  return taskTickets(
    settledTaskRows(state, currentIds).filter((t) =>
      isAwaitingMerge(t, state.openPrBranches),
    ),
    state,
  );
}

function queuedTickets(state: BoardState): Ticket[] {
  const { taskRows, queued, runByTask, openPrBranches } = state;
  const guardedIssues = new Set(
    taskRows
      .filter((t) => guardsIssue(t, runByTask, openPrBranches))
      .map((t) => t.issue_number),
  );

  return queued
    .filter((i) => !guardedIssues.has(i.number))
    .map((issue) => waitingTicket(issue, "queued", state));
}

function recentTickets(
  state: BoardState,
  currentIds: ReadonlySet<string>,
  parkedIssueNumbers: ReadonlySet<number>,
): Ticket[] {
  const settled = settledTaskRows(state, currentIds)
    .filter((t) => !isAwaitingMerge(t, state.openPrBranches))
    .filter((t) => !parkedIssueNumbers.has(t.issue_number ?? -1));

  return taskTickets(settled.slice(0, state.recentLimit), state);
}

function settledTaskRows(
  state: BoardState,
  currentIds: ReadonlySet<string>,
): LoopTaskRow[] {
  return state.taskRows.filter((t) => !currentIds.has(t.id));
}
