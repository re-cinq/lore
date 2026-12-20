// Instruments are resolved against the CURRENT global provider on every record, never at import: the metrics API has no proxy meter, so one created before a provider registers is a no-op for good (ADR-050).

import type { UnclearReason } from "../../domain/dod-verdict.js";
import { pipelineVersionOf } from "./pipeline-version.js";
import { floorRepoOf } from "../floor/floor-items.js";
import { instruments } from "./instruments.js";
import { modelVendor } from "../llm/model-vendor.js";

const GAP_THRESHOLD = 0.72;

export function isGapCandidate(topScore: number): boolean {
  return topScore < GAP_THRESHOLD;
}

export function traceHttp(
  method: string,
  path: string,
  statusCode: number,
  durationMs: number,
): void {
  const route = normalizePath(path);
  const { httpLatency, httpRequests } = instruments();

  httpLatency.record(durationMs, { method, path: route });
  httpRequests.add(1, { method, path: route, status: String(statusCode) });
}

export interface ToolCallRecord {
  tool: string;
  durationMs: number;
  success: boolean;
}

export function recordToolCall(call: ToolCallRecord): void {
  const { toolLatency, toolCalls, toolErrors } = instruments();

  toolLatency.record(call.durationMs, { tool: call.tool });
  toolCalls.add(1, { tool: call.tool, success: String(call.success) });

  if (!call.success) {
    toolErrors.add(1, { tool: call.tool });
  }
}

export function recordRetrieval(namespace: string, topScore: number): void {
  const { retrievalScore, retrievals, gapCandidates } = instruments();

  retrievalScore.record(topScore, { namespace });
  retrievals.add(1, { namespace });

  if (isGapCandidate(topScore)) {
    gapCandidates.add(1, { namespace });
  }
}

export function recordTaskCreated(taskType: string, repo: string): void {
  instruments().tasksCreated.add(1, { task_type: taskType, repo });
}

export function recordEpisodeWritten(source: string): void {
  instruments().episodesWritten.add(1, { source });
}

export interface StationRunRecord {
  station: string;
  outcome: "success" | "error";
  durationMs: number;
}

export function recordStationRun(run: StationRunRecord): void {
  const attributes = { station: run.station, outcome: run.outcome };
  const { stationRuns, stationLatency } = instruments();

  stationRuns.add(1, attributes);
  stationLatency.record(run.durationMs, attributes);
}

export type BusDeliveryResult = "done" | "failed" | "dead";

export function recordBusDelivery(
  eventName: string,
  result: BusDeliveryResult,
): void {
  instruments().busDeliveries.add(1, { event_name: eventName, result });
}

/** Reads the depth on every scrape; a read that throws reports nothing for that scrape rather than a zero. */
export function observeBusQueueDepth(read: () => Promise<number>): void {
  instruments().busQueueDepth.addCallback(async (result) => {
    const depth = await read().catch(() => null);

    if (depth !== null) {
      result.observe(depth);
    }
  });
}

/** `joined` is the floor's answer: true when the start landed on a run already open for the same subject. */
export type BilledWindow = "day" | "month";

export interface BilledObservation {
  value: number;
  attributes: { vendor: string; item: string; window: BilledWindow };
}

/** Observes what the invoices say on every scrape; a read that throws reports nothing for that scrape. */
export function observeBilledCost(
  read: () => Promise<BilledObservation[]>,
): void {
  instruments().billedCost.addCallback(async (result) => {
    const points = await read().catch(() => null);

    for (const point of points ?? []) {
      result.observe(point.value, point.attributes);
    }
  });
}

export function recordFloorStart(
  line: string,
  started: { joined: boolean },
): void {
  instruments().floorStarts.add(1, { line, joined: String(started.joined) });
}

/** How the implementation loop left a ticket: merged, closed because the work was already done, parked for a person, or deferred to the next tick after an infrastructure failure. The repository is named as the floor names it (`<github host>/<owner>/<name>`, lowercase), so one board filter matches this and the floor's own series. */
export type LoopTicketResult =
  "merged" | "closed_done" | "parked" | "deferred" | "requeued";

export function recordLoopTicket(
  repo: string,
  result: LoopTicketResult,
  lineHash?: string,
): void {
  instruments().loopTickets.add(1, { ...runLabels(repo, lineHash), result });
}

/** The loop parked a ticket its definition-of-done step found unclear. The repository is named as the floor names it. */
export function recordTicketParkedUnclear(
  repo: string,
  reason: UnclearReason,
): void {
  instruments().ticketsParkedUnclear.add(1, {
    repo: floorRepoOf(repo),
    reason,
  });
}

/** The labels of a series tied to a run: the repository as the floor names it, and the floor's pipeline version, left off when the run's line hash is not known. */
function runLabels(repo: string, lineHash: string | undefined) {
  return {
    repo: floorRepoOf(repo),
    ...(lineHash ? { pipeline_version: pipelineVersionOf(lineHash) } : {}),
  };
}

/** A changes-requested review landed on a loop pull request: a Gate 2 rejection. The repository is named as the floor names it. */
export function recordReviewChangesRequested(repo: string): void {
  instruments().reviewChangesRequested.add(1, { repo: floorRepoOf(repo) });
}

/** A human requested changes on a head the Lore code review check passed. The repository is named as the floor names it. */
export function recordReviewRejectedAfterPass(repo: string): void {
  instruments().reviewRejectedAfterPass.add(1, { repo: floorRepoOf(repo) });
}

/** A loop ticket merged: `passed` only when it took one run, no test-review send-back, no CI fix and no request for changes. */
export function recordTicketFirstPass(
  repo: string,
  outcome: { passed: boolean; lineHash?: string },
): void {
  instruments().ticketsFirstPass.add(1, {
    ...runLabels(repo, outcome.lineHash),
    passed: String(outcome.passed),
  });
}

export type LeadTimePhase = "queued_to_pr" | "pr_to_merged" | "total";

/** One phase of a loop ticket's lead time, in seconds, under the floor's repository name. */
export function recordTicketLeadTime(
  repo: string,
  { phase, seconds }: { phase: LeadTimePhase; seconds: number },
  lineHash?: string,
): void {
  if (isKnownAmount(seconds)) {
    instruments().ticketLeadTime.record(seconds, {
      ...runLabels(repo, lineHash),
      phase,
    });
  }
}

/** The floor cost in dollars of a merged change, under the repository as the floor names it. */
export function recordChangeCost(
  repo: string,
  costUsd: number,
  lineHash?: string,
): void {
  if (isKnownAmount(costUsd)) {
    instruments().changeCost.record(costUsd, runLabels(repo, lineHash));
  }
}

/** Unknown is not zero: a cost, duration or count that is not a real amount is left out of its series. */
function isKnownAmount(amount: number): boolean {
  return Number.isFinite(amount) && amount >= 0;
}

/** How long a requested review waited for a person, in seconds, under the repository as the floor names it. */
export function recordReviewResponse(repo: string, seconds: number): void {
  if (isKnownAmount(seconds)) {
    instruments().reviewResponse.record(seconds, { repo: floorRepoOf(repo) });
  }
}

/** Lore's blocking findings still open when a pull request merged: the gauge holds the newest merge's count for the repository (including zero), and the counter sums every open finding across merges. */
export function recordOpenBlockingFindings(repo: string, open: number): void {
  if (!isKnownAmount(open)) {
    return;
  }
  const labels = { repo: floorRepoOf(repo) };
  const { openBlockingFindings, openBlockingFindingsAtMerge } = instruments();

  openBlockingFindings.record(open, labels);
  openBlockingFindingsAtMerge.add(open, labels);
}

/** The human actions the factory needed for a story, each read from one GitHub event. */
export type HumanInterventionKind =
  "pr_closed_unmerged" | "human_commit" | "park_answered" | "ticket_edited";

export function recordHumanIntervention(
  repo: string,
  kind: HumanInterventionKind,
): void {
  instruments().humanInterventions.add(1, { repo: floorRepoOf(repo), kind });
}

export function recordWebhookEvent(eventName: string): void {
  instruments().webhookEvents.add(1, { event: eventName });
}

/** Why lore-api refused a request: no credential, a credential it does not know, a scope the route needs, a repository the caller may not reach, or a rate limit. */
export type RefusalReason =
  | "missing_token"
  | "invalid_token"
  | "insufficient_scope"
  | "repository_not_allowed"
  | "rate_limited";

export function recordRefusedRequest(reason: RefusalReason): void {
  instruments().authRefusals.add(1, { reason });
}

export function recordRefusedIdentityToken(): void {
  instruments().identityTokenRefusals.add(1);
}

export function recordSharedTokenUseMetric(caller: string | null): void {
  instruments().sharedTokenUses.add(1, { caller: caller ?? "unknown" });
}

export interface RepoMoveCounts {
  webhookUnmoved: number;
  workflowUnmoved: number;
}

/** Reads the counts on every scrape; a read that throws reports nothing for that scrape rather than a zero. */
export function observeRepoMoveCounts(
  read: () => Promise<RepoMoveCounts>,
): void {
  const { reposOnSharedWebhookSecret, reposWorkflowNotMoved } = instruments();

  reposOnSharedWebhookSecret.addCallback(async (result) => {
    const counts = await read().catch(() => null);

    if (counts) {
      result.observe(counts.webhookUnmoved);
    }
  });
  reposWorkflowNotMoved.addCallback(async (result) => {
    const counts = await read().catch(() => null);

    if (counts) {
      result.observe(counts.workflowUnmoved);
    }
  });
}

export function recordStaticAuthUseMetric(run: "named" | "none"): void {
  instruments().mcpStaticAuthUses.add(1, { run });
}

export function recordTokenRefreshFailure(): void {
  instruments().tokenRefreshFailures.add(1);
}

export function recordRevocationFailure(): void {
  instruments().revocationFailures.add(1);
}

export function recordUtopiaMirrorFailure(repo: string): void {
  instruments().utopiaMirrorFailures.add(1, { repo });
}

/** A part of a test report the Utopia mirror owes again, after a send that failed for `reason`. */
export function recordCoverageMirrorRetry(repo: string, reason: string): void {
  instruments().coverageMirrorRetries.add(1, { repo, reason });
}

/** A document set write held back, as a push that drew a later number wrote the set. */
export function recordDocSetHeldBack(repo: string): void {
  instruments().docSetsHeldBack.add(1, { repo });
}

/** A document push that went unordered, as the shared sequence could not be read. */
export function recordPushOrderFallback(repo: string): void {
  instruments().pushOrderFallbacks.add(1, { repo });
}

/** What one repo owes the Utopia mirror. */
export interface CoverageOwedObservation {
  repo: string;
  parts: number;
  oldestSeconds: number;
}

/** Observes the parts each repo owes the Utopia mirror, and the oldest one's age, on every scrape; a read that throws reports nothing for that scrape. */
export function observeCoverageOwed(
  read: () => Promise<CoverageOwedObservation[]>,
): void {
  const { coverageOwedParts, coverageOldestOwed } = instruments();
  const owed = () => read().catch(() => []);

  coverageOwedParts.addCallback(async (result) => {
    (await owed()).forEach(({ repo, parts }) =>
      result.observe(parts, { repo }),
    );
  });
  coverageOldestOwed.addCallback(async (result) => {
    (await owed()).forEach(({ repo, oldestSeconds }) =>
      result.observe(oldestSeconds, { repo }),
    );
  });
}

export function recordReworkAfterMerge(repo: string): void {
  instruments().reworkAfterMerge.add(1, { repo: floorRepoOf(repo) });
}

export type ContextAssemblyRecord = {
  backend: string;
  outcome: "ok" | "empty" | "error";
};

export function recordContextAssembly(assembly: ContextAssemblyRecord): void {
  instruments().contextAssemblies.add(1, assembly);
}

export interface LlmCallMetric {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  status: "success" | "failed";
}

export function recordLlmCall(call: LlmCallMetric): void {
  const byModel = { provider: modelVendor(call.model), model: call.model };
  const { llmCalls, llmTokens, llmCost } = instruments();

  llmCalls.add(1, { ...byModel, status: call.status });
  llmTokens.add(call.inputTokens, { ...byModel, kind: "input" });
  llmTokens.add(call.outputTokens, { ...byModel, kind: "output" });
  llmTokens.add(call.cacheReadTokens, { ...byModel, kind: "cache_read" });
  llmTokens.add(call.cacheWriteTokens, { ...byModel, kind: "cache_write" });
  llmCost.add(call.costUsd, byModel);
}

// Collapses ids and drops the query so a route is one series, not one per id.
function normalizePath(path: string): string {
  return path
    .replace(/\/[0-9a-f-]{36}/g, "/:id")
    .replace(/\?.*/, "")
    .split("/")
    .slice(0, 3)
    .join("/");
}
