// A loop ticket's pull request merging is the loop's own definition of success, whoever merged it (#2875-followup). The retry and dead-lettering are the bus's, so a floor out of reach costs a late settle and not a lost one.
import { recordTicketLeadTime } from "@re-cinq/lore-shared/otel/metrics.js";
import type { EventHandler } from "@re-cinq/lore-shared/project/events/drain-loop.js";
import {
  settleMergedLoopTicket,
  type MergeSuccessDeps,
} from "@re-cinq/lore-shared/backlog/loop-merge-success.js";
import type { TicketCostRuns } from "@re-cinq/lore-shared/backlog/ticket-cost.js";
import { recordMergedChangeCost } from "./change-cost-metric.js";
import {
  firstPassReadsOf,
  recordMergedFirstPass,
  type FirstPassReads,
} from "./first-pass-metric.js";

export type { FirstPassReads } from "./first-pass-metric.js";

export interface LeadTimeIssueEvent {
  event: string;
  label?: string;
  createdAt: string;
}

export interface LoopMergeDeps {
  settle: MergeSuccessDeps;
  /** The repository's runs and reviews; without it no first-pass outcome is recorded. */
  firstPassReads?: (repo: string) => Promise<FirstPassReads | undefined>;
  /** The repository's runs and what each cost; without it no change cost is recorded. */
  costedRuns?: (repo: string) => Promise<TicketCostRuns | undefined>;
  /** The issue's event history; without it the lead time is not recorded. */
  listIssueEvents?: (
    repo: string,
    issueNumber: number,
  ) => Promise<readonly LeadTimeIssueEvent[]>;
}

export interface LoopMergeIssueOps {
  comment(issueNumber: number, body: string): Promise<unknown>;
  removeLabel(issueNumber: number, label: string): Promise<void>;
  close(
    issueNumber: number,
    reason?: "completed" | "not_planned",
  ): Promise<void>;
  listEvents(issueNumber: number): Promise<readonly LeadTimeIssueEvent[]>;
}

/** Wires a repository project's issue port into both ticket settlement and lead-time lookup. */
export function withProjectIssues(
  settle: Omit<MergeSuccessDeps, "comment" | "removeLabel" | "closeIssue">,
  projectFor: (repo: string) => Promise<
    {
      issues: LoopMergeIssueOps;
      runs?: TicketCostRuns;
    } & Partial<FirstPassReads>
  >,
): LoopMergeDeps {
  return {
    settle: projectSettleDeps(settle, projectFor),
    listIssueEvents: async (repo, issueNumber) =>
      (await projectFor(repo)).issues.listEvents(issueNumber),
    firstPassReads: async (repo) => firstPassReadsOf(await projectFor(repo)),
    costedRuns: async (repo) => (await projectFor(repo)).runs,
  };
}

function projectSettleDeps(
  settle: Omit<MergeSuccessDeps, "comment" | "removeLabel" | "closeIssue">,
  projectFor: (repo: string) => Promise<{ issues: LoopMergeIssueOps }>,
): MergeSuccessDeps {
  return {
    ...settle,
    comment: async (repo, issueNumber, body) => {
      await (await projectFor(repo)).issues.comment(issueNumber, body);
    },
    removeLabel: async (repo, issueNumber, label) =>
      (await projectFor(repo)).issues.removeLabel(issueNumber, label),
    closeIssue: async (repo, issueNumber) =>
      (await projectFor(repo)).issues.close(issueNumber, "completed"),
  };
}

const LOOP_BRANCH = /^lore\/implementation-loop\/issue-(\d+)$/;

const PR_CLOSED = "github.pull_request.closed";

export const LOOP_MERGE_EVENTS: readonly string[] = [PR_CLOSED];

export function loopMergeHandlers(
  deps: LoopMergeDeps,
): Map<string, EventHandler> {
  return new Map<string, EventHandler>([
    [PR_CLOSED, onPullRequestClosed(deps)],
  ]);
}

interface MergedPull {
  repo: string;
  branch: string;
  prNumber: number | undefined;
  body: string | null | undefined;
  window: PullWindow | undefined;
}

interface PullWindow {
  openedMs: number;
  mergedMs: number;
}

function onPullRequestClosed(deps: LoopMergeDeps): EventHandler {
  return async (params) => {
    const pull = mergedPullOf(params);

    if (!pull) {
      return;
    }
    await recordLeadTime(deps, pull);
    await recordMergedFirstPass(deps.firstPassReads, pull);
    await recordMergedChangeCost(deps.costedRuns, pull);
    const outcome = await settleMergedLoopTicket(
      deps.settle,
      pull.repo,
      pull.branch,
      pull.body,
    );

    console.log(
      `[stations] loop-merge: ${pull.repo} ${pull.branch}: ${outcome}`,
    );
  };
}

function mergedPullOf(params: Record<string, unknown>): MergedPull | undefined {
  if (!isMergedPull(params.repo, params.branch, params.merged)) {
    return undefined;
  }

  return {
    repo: String(params.repo),
    branch: String(params.branch),
    prNumber:
      typeof params.pr_number === "number" ? params.pr_number : undefined,
    body: typeof params.body === "string" ? params.body : null,
    window: pullWindowOf(params.created_at, params.merged_at),
  };
}

function isMergedPull(
  repo: unknown,
  branch: unknown,
  merged: unknown,
): boolean {
  return Boolean(repo) && Boolean(branch) && merged === true;
}

function pullWindowOf(
  createdAt: unknown,
  mergedAt: unknown,
): PullWindow | undefined {
  const openedMs = parseIsoTimestamp(createdAt);
  const mergedMs = parseIsoTimestamp(mergedAt);

  return openedMs !== undefined && mergedMs !== undefined
    ? { openedMs, mergedMs }
    : undefined;
}

function parseIsoTimestamp(value: unknown): number | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const parsedMs = Date.parse(value);

  return Number.isNaN(parsedMs) ? undefined : parsedMs;
}

/** Unknown is not zero: no priority label before the PR opened, or no timestamps, records nothing. A failed lookup never blocks the settle. */
async function recordLeadTime(
  deps: LoopMergeDeps,
  pull: MergedPull,
): Promise<void> {
  const issue = loopIssueNumber(pull.branch);

  if (issue === undefined || !deps.listIssueEvents || !pull.window) {
    return;
  }

  try {
    const events = await deps.listIssueEvents(pull.repo, issue);
    const queuedMs = lastPriorityLabelBefore(events, pull.window.openedMs);

    if (queuedMs !== undefined) {
      recordLeadTimePhases(pull.repo, queuedMs, pull.window);
    }
  } catch (error) {
    console.warn(
      `[stations] loop-merge: lead time of ${pull.repo} ${pull.branch}: ${String(error)}`,
    );
  }
}

function loopIssueNumber(branch: string): number | undefined {
  const match = LOOP_BRANCH.exec(branch)?.[1];

  return match ? Number(match) : undefined;
}

interface TimedPriorityEvent {
  event: "labeled" | "unlabeled";
  label: string;
  atMs: number;
}

function lastPriorityLabelBefore(
  events: readonly LeadTimeIssueEvent[],
  openedMs: number,
): number | undefined {
  const active = new Map<string, number>();

  for (const change of priorityChangesBefore(events, openedMs)) {
    applyPriorityChange(active, change);
  }

  return active.size ? Math.max(...active.values()) : undefined;
}

function priorityChangesBefore(
  events: readonly LeadTimeIssueEvent[],
  openedMs: number,
): TimedPriorityEvent[] {
  return events
    .flatMap(toTimedPriorityEvent)
    .filter((change) => change.atMs <= openedMs)
    .sort((left, right) => left.atMs - right.atMs);
}

function toTimedPriorityEvent(event: LeadTimeIssueEvent): TimedPriorityEvent[] {
  if (!event.label?.startsWith("priority:")) {
    return [];
  }

  if (event.event !== "labeled" && event.event !== "unlabeled") {
    return [];
  }

  return [
    {
      event: event.event,
      label: event.label,
      atMs: Date.parse(event.createdAt),
    },
  ];
}

function applyPriorityChange(
  active: Map<string, number>,
  change: TimedPriorityEvent,
): void {
  if (change.event === "labeled") {
    active.set(change.label, change.atMs);

    return;
  }
  active.delete(change.label);
}

function recordLeadTimePhases(
  repo: string,
  queuedMs: number,
  window: PullWindow,
): void {
  recordTicketLeadTime(
    repo,
    "queued_to_pr",
    (window.openedMs - queuedMs) / 1000,
  );
  recordTicketLeadTime(
    repo,
    "pr_to_merged",
    (window.mergedMs - window.openedMs) / 1000,
  );
  recordTicketLeadTime(repo, "total", (window.mergedMs - queuedMs) / 1000);
}
