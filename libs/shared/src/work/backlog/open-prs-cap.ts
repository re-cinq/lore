// The implementation loop's cap on open ticket pull requests, `implementation_loop.max_open_prs` (specs/implementation-loop): a WIP limit beside `max_parallel`, which frees a run's slot when the run ends even while its pull request still waits for review.
import {
  implementationLoopMaxOpenPrs,
  openTicketWork,
} from "../../domain/loops/implementation-loop-max-open-prs.js";
import { implementationLoopMaxParallel } from "../../domain/loops/implementation-loop-max-parallel.js";
import type { LoopTickDeps } from "./implementation-loop-tick.js";
import { loopGuardOf } from "./ticket-guards.js";

type CapDeps = Pick<LoopTickDeps, "openTicketPrIssues">;
type BudgetDeps = Pick<
  LoopTickDeps,
  "openTicketPrIssues" | "openTicketRunIssues" | "isOnboarded"
>;

interface OpenWork {
  settings: unknown;
  runIssues: (number | null)[];
}

/** What the cap leaves a tick: how many tickets that add new work may start, and the issues it already counts, which add none when started, so they may start whatever the room. `reached` is the line to log when the cap is reached and nothing starts. */
export interface CapRoom {
  room: number;
  counted: ReadonlySet<number>;
  reached?: string;
}

const NO_CAP: CapRoom = { room: Infinity, counted: new Set() };
const UNREAD: CapRoom = { room: 0, counted: new Set() };

/** The room `implementation_loop.max_open_prs` leaves over the open ticket pull requests and the open ticket runs that have none yet; no cap when the setting is absent, and no room at all when GitHub cannot list the pull requests, since an unread count could overshoot the cap. */
export async function capRoomOf(
  repo: string,
  { settings, runIssues }: OpenWork,
  deps: CapDeps,
): Promise<CapRoom> {
  const cap = implementationLoopMaxOpenPrs(settings);

  if (cap === null) {
    return NO_CAP;
  }
  const prIssues = await openTicketPrIssuesOrNull(repo, deps);

  if (prIssues === null) {
    return UNREAD;
  }
  const open = openTicketWork(prIssues, runIssues);

  return {
    room: Math.max(0, cap - open),
    counted: new Set([...prIssues, ...runIssues.filter(isIssue)]),
    ...(open >= cap ? { reached: reachedLine(repo, { open, cap }) } : {}),
  };
}

/** What a tick may start: `slots` runs in all, and of them only as many new tickets as the cap's room. */
export interface TickBudget {
  slots: number;
  cap: CapRoom;
}

/** What this tick may start for the repo: nothing while a loop guard holds it, otherwise what `implementation_loop.max_parallel` leaves over the ticket runs already open, of which only what `implementation_loop.max_open_prs` leaves over the open ticket work may be new tickets. */
export async function tickBudget(
  repo: string,
  settings: unknown,
  deps: BudgetDeps,
): Promise<TickBudget | null> {
  if (await loopGuardOf(repo, settings, deps)) {
    return null;
  }
  const runIssues = await deps.openTicketRunIssues(repo);
  const slots = implementationLoopMaxParallel(settings) - runIssues.length;

  if (slots <= 0) {
    return null;
  }
  const cap = await capRoomOf(repo, { settings, runIssues }, deps);

  if (capShut(cap)) {
    logCapReached(cap);
  }

  return capShut(cap) ? null : { slots, cap };
}

/** Whether a candidate may start beside the `added` new tickets this tick already started: one the cap already counts always may. */
export function capAdmits(cap: CapRoom, issue: number, added: number): boolean {
  return cap.counted.has(issue) || added < cap.room;
}

/** Whether no candidate can start at all: no room, and no ticket the cap already counts. */
export function capShut(cap: CapRoom): boolean {
  return cap.room === 0 && cap.counted.size === 0;
}

/** Says why nothing started when the cap was reached. */
export function logCapReached(cap: CapRoom): void {
  if (cap.reached !== undefined) {
    console.log(cap.reached);
  }
}

function isIssue(issue: number | null): issue is number {
  return issue !== null;
}

async function openTicketPrIssuesOrNull(
  repo: string,
  deps: CapDeps,
): Promise<number[] | null> {
  try {
    return await deps.openTicketPrIssues(repo);
  } catch (err) {
    console.log(
      `[implementation-loop] ${repo}: starts nothing — the open pull requests could not be read for max_open_prs (${(err as Error).message})`,
    );

    return null;
  }
}

function reachedLine(
  repo: string,
  { open, cap }: { open: number; cap: number },
): string {
  return `[implementation-loop] ${repo}: starts nothing — ${open} ticket pull request(s) or run(s) without one are open, max_open_prs is ${cap}`;
}
