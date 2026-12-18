import type { EventHandler } from "../../outbound/project/events/drain-loop.js";
import type {
  IssueEvent,
  IssueRef,
} from "../../outbound/project/lib/github-port.js";
import {
  capAdmits,
  logCapReached,
  tickBudget,
  type CapRoom,
  type TickBudget,
} from "./open-prs-cap.js";
import type { OpenPr } from "./resume-branch.js";
import {
  orderBacklog,
  type RankingCriterion,
} from "../../domain/backlog/select-next-issue.js";

import {
  startFirstDependency,
  type PromotionPorts,
} from "./dependency-promotion.js";
import { startTicket } from "./start-ticket.js";
import { candidateHoldOf } from "./ticket-guards.js";

export { startTicket };

/** Narrow data slice so the tick is testable without the kernel (specs/implementation-loop FR2). */
export interface LoopTickDeps {
  listRepos(): Promise<string[]>;
  rawSettings(repo: string): Promise<unknown>;
  /** Whether the repo's onboarding PR has merged; the loop never picks for a repo that has not finished onboarding. */
  isOnboarded(repo: string): Promise<boolean>;
  /** The issue of each of the repository's open ticket runs, under either key a ticket's run has had, null for a run that names none; upkeep runs and plan tasks are not listed. */
  openTicketRunIssues(repo: string): Promise<(number | null)[]>;
  /** The issues whose ticket branch has an open pull request, draft or ready, from one read of the repository's open pull requests; throws when GitHub cannot answer. Asked for the cap `implementation_loop.max_open_prs` sets, 20 when unset, once a slot is free. */
  openTicketPrIssues(repo: string): Promise<number[]>;
  activeTaskByIssue(
    repo: string,
    issueNumber: number,
  ): Promise<{ id: string; status: string } | null>;
  listIssues(repo: string): Promise<IssueRef[]>;
  createTask(input: {
    description: string;
    taskType: string;
    targetRepo: string;
    createdBy: string;
    contextBundle: Record<string, unknown>;
  }): Promise<{ task_id: string }>;
  setTaskColumns(
    taskId: string,
    columns: Record<string, unknown>,
  ): Promise<void>;
  /** `undefined` when the port cannot answer — unknown must never read as "no branch". */
  branchExists(repo: string, branch: string): Promise<boolean | undefined>;
  /** `true` when the branch's head is already an ancestor of the base — every commit is on main, a resumed run cannot push anything new. `undefined` when the port cannot answer. */
  branchMerged(repo: string, branch: string): Promise<boolean | undefined>;
  openPrForBranch(repo: string, branch: string): Promise<OpenPr | null>;
  /** Numbers of the open issues linked as blocking this one; asked only of a ticket that carries blocked-by links. */
  openBlockers(repo: string, issueNumber: number): Promise<number[]>;
  /** One issue as GitHub holds it; null when it is not there. A rejection means GitHub could not answer. */
  getIssue(repo: string, issueNumber: number): Promise<IssueRef | null>;
  /** The issue's event history, oldest first: who queued the ticket. A rejection means GitHub could not answer, and the ticket waits for the next tick. */
  issueEvents(repo: string, issueNumber: number): Promise<IssueEvent[]>;
  /** What happens once the ticket's task exists. Where Lore's own Floor walks the loop this does nothing, because its worker claims the pending task; where the external floor does, this starts the run. */
  started(ticket: StartedTicket): Promise<void>;
}

/** A ticket the tick has just minted a task for. */
export interface StartedTicket {
  repo: string;
  taskId: string;
  branch: string;
  issue: Pick<IssueRef, "number" | "title">;
  /** The ticket as the agents read it. */
  description: string;
  /** The pull request a resumed branch already has; null for a fresh branch, and for a resumed one nobody opened a pull request for. */
  openPr: OpenPr | null;
  /** Where the run starts; left out, the line's entry. */
  entry?: string;
  /** GitHub's id of the person the run belongs to: who queued the ticket, else its author; null when neither is known. */
  ownerId: number | null;
}

/** One tick of the self-re-arming backlog loop (FR2): serialized per repo by the open-run subject key, per issue by `activeTaskByIssue` (FR1's "no open PR already referencing it"); a cross-issue race settles via the unique `(repo, subject_key)` index. */
export function createImplementationLoopTickHandler(
  deps: LoopTickDeps,
): EventHandler {
  return async (params) => {
    const repos =
      typeof params.repo === "string" && params.repo.length > 0
        ? [params.repo]
        : await deps.listRepos();

    for (const repo of repos) {
      try {
        await tickRepo(repo, deps);
      } catch (err) {
        console.error(
          `[implementation-loop] ${repo}: ${(err as Error).message}`,
        );
      }
    }
  };
}

async function tickRepo(repo: string, deps: LoopTickDeps): Promise<void> {
  const settings = await deps.rawSettings(repo);
  const budget = await tickBudget(repo, settings, deps);

  if (budget === null) {
    return;
  }

  const criteria = rankingCriteriaFor(settings);
  const ordered = orderBacklog(
    await deps.listIssues(repo),
    criteria !== undefined ? { criteria } : undefined,
  );

  await startUpTo(budget, { repo, ordered }, deps);
}

interface BacklogWalk {
  repo: string;
  ordered: IssueRef[];
}

/** Starts a run for each of the next `slots` unguarded tickets the cap admits, in pick order, walking the backlog once. */
async function startUpTo(
  budget: TickBudget,
  { repo, ordered }: BacklogWalk,
  deps: LoopTickDeps,
): Promise<void> {
  const walk = await walkBacklog(
    budget,
    { repo, ordered: firstOfEachIssue(ordered) },
    deps,
  );

  if (walk.started === 0) {
    logCapReached(budget.cap);
  }

  if (walk.started < budget.slots) {
    logNoPick(repo, walk.started === 0 ? walk.guarded : []);
  }
}

/** Keeps each issue's first place in pick order: the issue list is merged from pages, so an issue that moved between them can arrive twice and would be started twice. */
function firstOfEachIssue(ordered: IssueRef[]): IssueRef[] {
  const seen = new Set<number>();

  return ordered.filter(({ number }) => {
    if (seen.has(number)) {
      return false;
    }
    seen.add(number);

    return true;
  });
}

interface WalkOutcome {
  started: number;
  /** Of the started, those the cap did not already count. */
  added: number;
  guarded: number[];
  startedIssues: Set<number>;
}

/** Asks each candidate's guard at most once and starts the unguarded ones as it meets them, until `slots` are started. Walks past guarded tickets rather than stopping on the first one — returning on the guarded HEAD froze the backlog behind one unmerged PR twice (27h 2026-08-30, overnight 2026-09-02). */
async function walkBacklog(
  { slots, cap }: TickBudget,
  { repo, ordered }: BacklogWalk,
  deps: LoopTickDeps,
): Promise<WalkOutcome> {
  const outcome = emptyOutcome();

  for (const candidate of ordered) {
    if (outcome.started === slots) {
      break;
    }

    const context = { deps, outcome, cap };

    if (admits(context, candidate.number)) {
      await visitCandidate(repo, candidate, context);
    }
  }

  return outcome;
}

function emptyOutcome(): WalkOutcome {
  return { started: 0, added: 0, guarded: [], startedIssues: new Set() };
}

interface VisitContext {
  deps: LoopTickDeps;
  outcome: WalkOutcome;
  cap: CapRoom;
}

/** Whether the cap has room for the ticket and this tick has not started it already. */
function admits({ outcome, cap }: VisitContext, issueNumber: number): boolean {
  return (
    !outcome.startedIssues.has(issueNumber) &&
    capAdmits(cap, issueNumber, outcome.added)
  );
}

/** Starts the candidate when no guard holds it; one an earlier task holds is noted for the no-pick line, and one that waits on open dependencies gives its slot to the first of them the loop can start. */
async function visitCandidate(
  repo: string,
  candidate: IssueRef,
  context: VisitContext,
): Promise<void> {
  const { deps, outcome } = context;
  const hold = await candidateHoldOf(repo, candidate, deps);

  if (hold.guard === "active_task") {
    outcome.guarded.push(candidate.number);
  }

  if (hold.guard === "open_blocker") {
    await startDependencyOf(repo, candidate, hold.waitsOn, context);
  }

  if (hold.guard === null) {
    await startCounted(repo, candidate, context);
  }
}

async function startDependencyOf(
  repo: string,
  waiting: IssueRef,
  waitsOn: number[],
  context: VisitContext,
): Promise<void> {
  const ports = promotionPortsOf(repo, context, waiting.number);

  await startFirstDependency(repo, { waiting: waiting.number, waitsOn }, ports);
}

function promotionPortsOf(
  repo: string,
  context: VisitContext,
  waiting: number,
): PromotionPorts {
  return {
    visited: new Set([waiting]),
    deps: context.deps,
    admits: (issueNumber) => admits(context, issueNumber),
    start: (ticket) => startCounted(repo, ticket, context),
  };
}

async function startCounted(
  repo: string,
  ticket: IssueRef,
  { deps, outcome, cap }: VisitContext,
): Promise<void> {
  await startTicket(repo, ticket, deps);
  outcome.started++;
  outcome.startedIssues.add(ticket.number);
  outcome.added += cap.counted.has(ticket.number) ? 0 : 1;
}

const VALID_RANKING_CRITERIA = new Set<string>([
  "priority",
  "age",
  "unblocks",
  "size",
]);

export function rankingCriteriaFor(
  settings: unknown,
): RankingCriterion[] | undefined {
  const rawCriteria = toRecord(toRecord(settings)?.backlog_ranking)?.criteria;

  if (!Array.isArray(rawCriteria)) {
    return undefined;
  }
  const filtered = rawCriteria.filter((crit): crit is RankingCriterion =>
    VALID_RANKING_CRITERIA.has(String(crit)),
  );

  return filtered.length > 0 ? filtered : undefined;
}

function toRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }

  return raw as Record<string, unknown>;
}

/** A backlog that EXISTS but can't be picked must say so — silence here once ate a morning of diagnosis. */
function logNoPick(repo: string, guarded: number[]): void {
  if (guarded.length === 0) {
    return;
  }

  console.log(
    `[implementation-loop] ${repo}: no pick — ${guarded.length} eligible ticket(s), all awaiting an earlier task (${guarded.map((n) => `#${n}`).join(", ")})`,
  );
}
