// The GitHub half of the implementation loop's sections: the open blockers of the queued tickets, and the open pull requests a settled task could still hold a ticket through.
import type { IssueRef } from "../../issue-ref.js";
import { writtenDependencies } from "../../backlog/ticket-dependencies.js";
import { isSettledTask } from "../../task-states.js";
import type { LoopTaskRow } from "./implementation-loop-ticket.js";

type OpenIssues = readonly IssueRef[];

/** The repository's issues, as the loop's blockers are read from them. */
export interface BlockerReads {
  openBlockers(number: number): Promise<number[]>;
  get(number: number): Promise<IssueRef | null>;
}

/** Each queued ticket's open blockers: its blocked-by links, read only when its listing reports one (the driver's own rule, FR2), and the open issues its text depends on. A ticket nothing blocks is left out. */
export async function readOpenBlockers(
  issues: BlockerReads,
  queued: OpenIssues,
  openIssues: OpenIssues,
): Promise<Map<number, number[]>> {
  const open = new Set(openIssues.map((i) => i.number));
  const held = await Promise.all(
    queued.map(async (i): Promise<[number, number[]]> => {
      const linked = i.blockedByCount
        ? await issues.openBlockers(i.number)
        : [];
      const written = await openWritten(issues, i, linked, open);

      return [i.number, [...linked, ...written]];
    }),
  );

  return new Map(held.filter(([, blockers]) => blockers.length > 0));
}

/** The open issues a ticket's prose depends on, minus those already linked. */
async function openWritten(
  issues: BlockerReads,
  issue: IssueRef,
  linked: number[],
  open: Set<number>,
): Promise<number[]> {
  const candidates = writtenDependencies(issue.body ?? "", issue.number).filter(
    (n) => !linked.includes(n),
  );
  const closed = await Promise.all(
    candidates.map(async (n) => !open.has(n) && (await isClosed(issues, n))),
  );

  return candidates.filter((_, idx) => !closed[idx]);
}

/** A dependency that cannot be read counts as open, the tick's own rule. */
async function isClosed(
  issues: BlockerReads,
  number: number,
): Promise<boolean> {
  const issue = await issues.get(number).catch(() => null);

  return issue?.state === "closed";
}

/** Pull requests matter only to a queued ticket whose task settled, so a backlog with none of those costs no GitHub read. */
export async function readOpenPrBranches(
  openPullBranches: () => Promise<readonly string[]>,
  queued: OpenIssues,
  taskRows: readonly LoopTaskRow[],
): Promise<Set<string>> {
  const queuedNumbers = new Set(queued.map((i) => i.number));
  const settledOnQueued = taskRows.some(
    (t) =>
      isSettledTask(t.status) &&
      t.issue_number !== null &&
      queuedNumbers.has(t.issue_number),
  );

  return new Set(settledOnQueued ? await openPullBranches() : []);
}
