// What keeps a ticket from being started, asked the same way by the tick walking the backlog and by a person naming one ticket (specs/implementation-loop).
import { writtenDependencies } from "../../domain/backlog/ticket-dependencies.js";
import { MAX_TASK_DESCRIPTION_CHARS } from "../../domain/task-description.js";
import {
  loopHold,
  switchHold,
  type LoopHold,
} from "../../domain/loops/loop-hold.js";
import type { IssueRef } from "../../outbound/project/lib/github-port.js";
import type { LoopTickDeps } from "./implementation-loop-tick.js";
import { ticketTextTooLong } from "../../domain/backlog/ticket-description.js";
import { taskHoldingTicket } from "./ticket-holder.js";

export type LoopGuard = LoopHold["guard"];

export type TicketGuard =
  | LoopGuard
  | "issue_not_open"
  | "text_too_long"
  | "open_blocker"
  | "active_task";

export type TicketGuardDeps = Pick<
  LoopTickDeps,
  | "rawSettings"
  | "isOnboarded"
  | "listIssues"
  | "openBlockers"
  | "getIssue"
  | "activeTaskByIssue"
  | "openPrForBranch"
>;

/** Whether the repo's loop may start work at all: switched on, not paused, onboarded. A repo that is on but not onboarded says so, because a tick that only walked onboarded repos once skipped such a repo with no trace at all. */
export async function loopGuardOf(
  repo: string,
  settings: unknown,
  deps: Pick<TicketGuardDeps, "isOnboarded">,
): Promise<LoopGuard | null> {
  const switched = switchHold("implementation", settings);

  if (switched) {
    return switched.guard;
  }
  const hold = loopHold("implementation", settings, {
    onboarded: await deps.isOnboarded(repo),
  });

  if (!hold) {
    return null;
  }
  logNotOnboarded(repo);

  return hold.guard;
}

function logNotOnboarded(repo: string): void {
  console.log(
    `[implementation-loop] ${repo}: loop enabled but the repo is not onboarded — its onboarding PR has not merged, so no ticket is picked`,
  );
}

/** What keeps one open ticket from being started, and the issues it waits on while that is a dependency. */
export interface CandidateHold {
  guard: TicketGuard | null;
  waitsOn: number[];
}

/** The guard that keeps one open ticket from being started, or null. A ticket no pod could start on is walked past, not dispatched, and the driver logs why. */
export async function candidateGuardOf(
  repo: string,
  candidate: IssueRef,
  deps: TicketGuardDeps,
): Promise<TicketGuard | null> {
  return (await candidateHoldOf(repo, candidate, deps)).guard;
}

export async function candidateHoldOf(
  repo: string,
  candidate: IssueRef,
  deps: TicketGuardDeps,
): Promise<CandidateHold> {
  if (ticketTextTooLong(candidate)) {
    logTextTooLong(repo, candidate.number);

    return { guard: "text_too_long", waitsOn: [] };
  }
  const waitsOn = await openDependenciesOf(repo, candidate, deps);

  if (waitsOn.length > 0) {
    logWaitsOn(repo, candidate.number, waitsOn);

    return { guard: "open_blocker", waitsOn };
  }
  const held = await taskHoldingTicket(deps, repo, candidate.number);

  return { guard: held ? "active_task" : null, waitsOn: [] };
}

/** The issues a ticket waits on that are not closed: its blocked-by links and the dependencies its text names. An issue that cannot be read counts as open, because unknown must never read as done. A ticket whose blockers are still open is walked past, not dispatched: no pod can build on work that has not landed (run db0304bb). It is picked again on the first tick after its last dependency closes, with no label to lift. */
async function openDependenciesOf(
  repo: string,
  candidate: IssueRef,
  deps: Pick<TicketGuardDeps, "openBlockers" | "getIssue">,
): Promise<number[]> {
  const linked = candidate.blockedByCount
    ? await deps.openBlockers(repo, candidate.number)
    : [];
  const written = await Promise.all(
    writtenDependencies(candidate.body ?? "", candidate.number)
      .filter((number) => !linked.includes(number))
      .map(async (number) =>
        (await isClosed(repo, number, deps)) ? null : number,
      ),
  );

  return [...linked, ...written.filter((number) => number !== null)];
}

async function isClosed(
  repo: string,
  issueNumber: number,
  deps: Pick<TicketGuardDeps, "getIssue">,
): Promise<boolean> {
  const issue = await deps.getIssue(repo, issueNumber).catch(() => null);

  return issue?.state === "closed";
}

function logWaitsOn(repo: string, issueNumber: number, open: number[]): void {
  console.log(
    `[implementation-loop] ${repo}: skipped #${issueNumber} — waits on open blocker(s) ${open.map((n) => `#${n}`).join(", ")}`,
  );
}

/** A ticket whose text is too long is walked past, not minted: task creation would refuse it, and a refusal thrown at the head froze re-cinq/Otto's backlog for two days. */
function logTextTooLong(repo: string, issueNumber: number): void {
  console.log(
    `[implementation-loop] ${repo}: skipped #${issueNumber} — ticket text too long: its title and body exceed the ${MAX_TASK_DESCRIPTION_CHARS}-char task description limit`,
  );
}
