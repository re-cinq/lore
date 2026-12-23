import type { PullRequests } from "@re-cinq/lore-shared/project/pulls/pull-requests.js";
import type { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";

/** What the Quality gate reads of a repository: its floor runs and its pull request reviews. */
export interface QualityReads {
  runs: Pick<FloorRuns, "every" | "visits">;
  pulls: Pick<PullRequests, "listReviews">;
}

export interface MergedLoopTicket {
  issueNumber: number;
  prNumber: number;
}

export type QualityReason =
  | "clean"
  | "extra_run"
  | "send_back"
  | "ci_fix"
  | "review_fix"
  | "changes_requested";

export interface QualityItem extends MergedLoopTicket {
  passed: boolean;
  reasons: QualityReason[];
}

export interface QualityGate {
  items: QualityItem[];
  passed: number;
}

type Visit = Awaited<ReturnType<FloorRuns["visits"]>>[number];
type Review = Awaited<ReturnType<PullRequests["listReviews"]>>[number];

const LOOP_LINE = "implementation-loop";

/** Classifies each merged loop ticket by the factory's first-pass rule (`apps/stations/src/events/first-pass-metric.ts`); a ticket with no ticket run is unknown and left out. */
export async function qualityGateOf(
  reads: QualityReads,
  tickets: readonly MergedLoopTicket[],
): Promise<QualityGate> {
  const classified = await Promise.all(
    tickets.map((ticket) => classifyTicket(reads, ticket)),
  );
  const outcomes = classified.filter((outcome) => outcome !== undefined);

  return {
    items: outcomes,
    passed: outcomes.filter((outcome) => outcome.passed).length,
  };
}

async function classifyTicket(
  reads: QualityReads,
  ticket: MergedLoopTicket,
): Promise<QualityItem | undefined> {
  const runs = await loopRunsForTicket(reads.runs, ticket);

  if (runs.length === 0) {
    return undefined;
  }
  const reviews = await reads.pulls.listReviews(ticket.prNumber);
  const visits = (
    await Promise.all(runs.map((run) => reads.runs.visits(run.id)))
  ).flat();
  const reasons = failureReasons(runs.length, visits, reviews);

  return reasons.length === 0
    ? { ...ticket, passed: true, reasons: ["clean"] }
    : { ...ticket, passed: false, reasons };
}

async function loopRunsForTicket(
  runs: Pick<FloorRuns, "every">,
  ticket: MergedLoopTicket,
) {
  const ticketRuns = await runs.every({
    line: LOOP_LINE,
    subject: `backlog:ticket-${ticket.issueNumber}`,
  });

  if (ticketRuns.length === 0) {
    return [];
  }
  const upkeepRuns = await runs.every({
    line: LOOP_LINE,
    subject: `backlog:upkeep-${ticket.prNumber}`,
  });

  return [...ticketRuns, ...upkeepRuns];
}

function failureReasons(
  runCount: number,
  visits: readonly Visit[],
  reviews: readonly Review[],
): QualityReason[] {
  return [
    ...(runCount > 1 ? (["extra_run"] as const) : []),
    ...visitFailureReasons(visits),
    ...(reviews.some((review) => review.state === "CHANGES_REQUESTED")
      ? (["changes_requested"] as const)
      : []),
  ];
}

function visitFailureReasons(visits: readonly Visit[]): QualityReason[] {
  return [
    ...(visits.some(sentBack) ? (["send_back"] as const) : []),
    ...(visits.some((visit) => visit.nodeId === "fix-ci")
      ? (["ci_fix"] as const)
      : []),
    ...(visits.some((visit) => visit.nodeId === "fix-review")
      ? (["review_fix"] as const)
      : []),
  ];
}

function sentBack(visit: Pick<Visit, "nodeId" | "report">): boolean {
  return (
    visit.nodeId === "test-review" &&
    visit.report?.outcome === "changes_requested"
  );
}
