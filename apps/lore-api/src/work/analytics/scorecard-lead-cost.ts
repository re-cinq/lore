// Live median/P85 lead time and average cost per merged loop change.
import { issueNumberFromLoopBranch } from "@re-cinq/lore-shared/backlog/loop-merge-success.js";
import {
  runsCostUsd,
  ticketRunsOf,
  type TicketCostRuns,
} from "@re-cinq/lore-shared/backlog/ticket-cost.js";

const WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

export interface ScorecardPullRecord {
  repo: string;
  prNumber: number;
  branch: string;
  merged: boolean;
  openedAt: string;
  mergedAt: string | null;
}

interface ScorecardIssueEvent {
  event: string;
  label?: string;
  createdAt: string;
}

export interface ScorecardLeadCostItem {
  repo: string;
  issueNumber: number;
  prNumber: number;
  branch: string;
  queuedAt: string | null;
  openedAt: string;
  mergedAt: string;
  leadTimeSeconds: number | null;
  costUsd: number | null;
  runIds: string[];
}

export interface ScorecardLeadCostResult {
  windowDays: 30;
  leadTime: {
    medianSeconds: number | null;
    p85Seconds: number | null;
    itemCount: number;
  };
  cost: { averageUsd: number | null; itemCount: number };
  items: ScorecardLeadCostItem[];
}

export interface ScorecardLeadCostInput {
  pulls: readonly ScorecardPullRecord[];
  now: Date;
  listIssueEvents: (
    repo: string,
    issueNumber: number,
  ) => Promise<readonly ScorecardIssueEvent[]>;
  runsFor: (repo: string) => Promise<TicketCostRuns | undefined>;
}

interface MergedLoopPull {
  pull: ScorecardPullRecord;
  issueNumber: number;
  mergedAt: string;
  mergedMs: number;
}

interface TicketCostSummary {
  costUsd: number | null;
  runIds: string[];
}

interface PriorityStamp {
  labeled: boolean;
  label: string;
  atMs: number;
}

export async function computeScorecardLeadCost(
  input: ScorecardLeadCostInput,
): Promise<ScorecardLeadCostResult> {
  const mergedPulls = mergedLoopPullsInWindow(input.pulls, input.now);
  const scopedInput = { ...input, runsFor: memoizeRunsByRepo(input.runsFor) };
  const mergedChanges = await Promise.all(
    mergedPulls.map((merged) => measureMergedPull(scopedInput, merged)),
  );

  return summarizeLeadCost(mergedChanges);
}

function mergedLoopPullsInWindow(
  pulls: readonly ScorecardPullRecord[],
  now: Date,
): MergedLoopPull[] {
  const nowMs = now.getTime();

  return pulls.flatMap((pull) => toMergedLoopPull(pull, nowMs));
}

function toMergedLoopPull(
  pull: ScorecardPullRecord,
  nowMs: number,
): MergedLoopPull[] {
  if (!pull.merged || pull.mergedAt === null) {
    return [];
  }
  const issueNumber = issueNumberFromLoopBranch(pull.branch);
  const mergedMs = Date.parse(pull.mergedAt);
  const inWindow = mergedMs <= nowMs && mergedMs > nowMs - WINDOW_DAYS * DAY_MS;

  return issueNumber !== null && inWindow
    ? [{ pull, issueNumber, mergedAt: pull.mergedAt, mergedMs }]
    : [];
}

function memoizeRunsByRepo(
  runsFor: ScorecardLeadCostInput["runsFor"],
): ScorecardLeadCostInput["runsFor"] {
  const runsByRepo = new Map<string, Promise<TicketCostRuns | undefined>>();

  return (repo) =>
    remember(runsByRepo, repo, async () => {
      const runs = await runsFor(repo);

      return runs && memoizeTicketCostRuns(runs);
    });
}

function memoizeTicketCostRuns(runs: TicketCostRuns): TicketCostRuns {
  const everyByQuery = new Map<string, ReturnType<TicketCostRuns["every"]>>();
  const costByRunId = new Map<string, ReturnType<TicketCostRuns["runCost"]>>();

  return {
    every: (filter, ask) =>
      remember(everyByQuery, JSON.stringify({ filter, ask }), async () =>
        runs.every(filter, ask),
      ),
    runCost: (runId) =>
      remember(costByRunId, runId, async () => runs.runCost(runId)),
  };
}

function remember<Key, Entry>(
  entries: Map<Key, Promise<Entry>>,
  key: Key,
  read: () => Promise<Entry>,
): Promise<Entry> {
  const kept = entries.get(key);

  if (kept) {
    return kept;
  }
  const pending = read();

  entries.set(key, pending);

  return pending;
}

async function measureMergedPull(
  input: ScorecardLeadCostInput,
  merged: MergedLoopPull,
): Promise<ScorecardLeadCostItem> {
  const { pull, issueNumber } = merged;
  const queuedMs = await queuedMsOf(
    input,
    pull.repo,
    issueNumber,
    Date.parse(pull.openedAt),
  );
  const cost = await costOf(input, pull.repo, issueNumber);

  return buildLeadCostItem(merged, queuedMs, cost);
}

async function queuedMsOf(
  input: ScorecardLeadCostInput,
  repo: string,
  issueNumber: number,
  openedMs: number,
): Promise<number | null> {
  if (Number.isNaN(openedMs)) {
    return null;
  }

  try {
    const events = await input.listIssueEvents(repo, issueNumber);

    return latestActivePriorityMs(events, openedMs);
  } catch {
    return null;
  }
}

function latestActivePriorityMs(
  events: readonly ScorecardIssueEvent[],
  openedMs: number,
): number | null {
  const activeSince = new Map<string, number>();

  for (const stamp of orderedPriorityStamps(events, openedMs)) {
    recordPriorityStamp(activeSince, stamp);
  }

  return activeSince.size ? Math.max(...activeSince.values()) : null;
}

function orderedPriorityStamps(
  events: readonly ScorecardIssueEvent[],
  openedMs: number,
): PriorityStamp[] {
  return events
    .flatMap(toPriorityStamp)
    .filter((stamp) => stamp.atMs <= openedMs)
    .sort((left, right) => left.atMs - right.atMs);
}

function toPriorityStamp(event: ScorecardIssueEvent): PriorityStamp[] {
  const isLabelToggle =
    event.event === "labeled" || event.event === "unlabeled";

  if (!isLabelToggle || !event.label?.startsWith("priority:")) {
    return [];
  }

  return [
    {
      labeled: event.event === "labeled",
      label: event.label,
      atMs: Date.parse(event.createdAt),
    },
  ];
}

function recordPriorityStamp(
  activeSince: Map<string, number>,
  stamp: PriorityStamp,
): void {
  if (stamp.labeled) {
    activeSince.set(stamp.label, stamp.atMs);

    return;
  }
  activeSince.delete(stamp.label);
}

async function costOf(
  input: ScorecardLeadCostInput,
  repo: string,
  issueNumber: number,
): Promise<TicketCostSummary> {
  try {
    const runs = await input.runsFor(repo);

    if (!runs) {
      return { costUsd: null, runIds: [] };
    }
    const ticketRuns = await ticketRunsOf(runs, { repo, issueNumber });

    return {
      costUsd: await runsCostUsd(runs, ticketRuns),
      runIds: ticketRuns.map((run) => run.id),
    };
  } catch {
    return { costUsd: null, runIds: [] };
  }
}

function buildLeadCostItem(
  { pull, issueNumber, mergedAt, mergedMs }: MergedLoopPull,
  queuedMs: number | null,
  { costUsd, runIds }: TicketCostSummary,
): ScorecardLeadCostItem {
  return {
    repo: pull.repo,
    issueNumber,
    prNumber: pull.prNumber,
    branch: pull.branch,
    queuedAt: queuedMs === null ? null : new Date(queuedMs).toISOString(),
    openedAt: pull.openedAt,
    mergedAt,
    leadTimeSeconds: leadSecondsBetween(queuedMs, mergedMs),
    costUsd,
    runIds,
  };
}

function leadSecondsBetween(
  queuedMs: number | null,
  mergedMs: number,
): number | null {
  if (queuedMs === null) {
    return null;
  }
  const leadSeconds = (mergedMs - queuedMs) / 1000;

  return Number.isFinite(leadSeconds) && leadSeconds >= 0 ? leadSeconds : null;
}

function summarizeLeadCost(
  mergedChanges: ScorecardLeadCostItem[],
): ScorecardLeadCostResult {
  return {
    windowDays: WINDOW_DAYS,
    leadTime: leadTimeSummary(mergedChanges),
    cost: costSummary(mergedChanges),
    items: mergedChanges,
  };
}

function leadTimeSummary(
  mergedChanges: readonly ScorecardLeadCostItem[],
): ScorecardLeadCostResult["leadTime"] {
  const ordered = mergedChanges
    .flatMap((change) =>
      change.leadTimeSeconds === null ? [] : [change.leadTimeSeconds],
    )
    .sort((left, right) => left - right);

  return {
    medianSeconds: medianOfOrdered(ordered),
    p85Seconds: ordered.length
      ? ordered[Math.ceil(0.85 * ordered.length) - 1]
      : null,
    itemCount: ordered.length,
  };
}

function medianOfOrdered(ordered: readonly number[]): number | null {
  const middle = Math.floor(ordered.length / 2);

  if (ordered.length === 0) {
    return null;
  }

  return ordered.length % 2
    ? ordered[middle]
    : (ordered[middle - 1] + ordered[middle]) / 2;
}

function costSummary(
  mergedChanges: readonly ScorecardLeadCostItem[],
): ScorecardLeadCostResult["cost"] {
  const costs = mergedChanges.flatMap((change) =>
    change.costUsd === null ? [] : [change.costUsd],
  );
  const total = costs.reduce((sum, sample) => sum + sample, 0);

  return {
    averageUsd: costs.length ? total / costs.length : null,
    itemCount: costs.length,
  };
}
