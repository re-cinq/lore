import {
  describeUnclear,
  dodResolvedReason,
  unclearReasonOf,
  type UnclearReason,
} from "../../domain/dod-verdict.js";
import {
  recordLoopTicket,
  recordTicketParkedUnclear,
  type LoopTicketResult,
} from "../../outbound/otel/metrics.js";
import type { RunGraph } from "../../domain/run-graph.js";
import {
  LOOP_PARKING_PREFIX,
  LORE_BLOCKED_LABEL,
} from "../../domain/backlog/labels.js";
import {
  commentDeferral,
  commentRequeue,
  erroredVerdict,
  nodeIdsOfType,
  routedIntoRetrospective,
  type ParkVerdict,
} from "./loop-infra-deferral.js";

/** The closed run's slice the hook reads — structurally satisfied by AssemblyRunRecord. */
export interface ClosedLoopRun {
  id: string;
  repo: string;
  blueprintName: string;
  taskId?: string | null;
  /** The ticket's branch (FR11) — what every attempt on one ticket shares, so an infrastructure deferral can be counted across runs. */
  branch?: string | null;
  /** The version of the line the run started on, as the floor hashes it. */
  lineHash?: string;
  args: Record<string, unknown>;
  graph: RunGraph | null;
  /** Where the ticket came from: the repository's backlog (the default), or a plan, whose task the executor starts once and no tick picks again. */
  source?: "backlog" | "plan";
}

/** One recorded node visit, as the hook reads it: `failureDetail` is where a node's own words about why it stopped are persisted (the definition-of-done verdict rides it, FR8). */
export interface StationVisit {
  nodeId: string;
  iteration: number;
  outcome: string | null;
  failureDetail?: string | null;
  /** The shared FailureCategory of a failed visit — `unclaimed`/`infra` mean nothing about the ticket, only about the cluster. */
  failureClass?: string | null;
}

export interface LoopRunClosedDeps {
  getTaskIssueNumber(taskId: string): Promise<number | null>;
  listStationRuns(runId: string): Promise<StationVisit[]>;
  addLabel(repo: string, issueNumber: number, label: string): Promise<void>;
  comment(repo: string, issueNumber: number, body: string): Promise<void>;
  closeIssue(repo: string, issueNumber: number): Promise<void>;
  closePr(repo: string, prNumber: number): Promise<void>;
  /** Stores why the ticket was parked or deferred on its task: the issue comment says it on GitHub, and the backlog page reads it from here. */
  recordWhy(taskId: string, why: string): Promise<void>;
  /** Re-arm: emit `cron.implementation_loop.tick` scoped to the repo, so the next ticket starts in seconds, not at the next 5-minute safety tick. */
  emitTick(repo: string): Promise<void>;
  /** How many EARLIER runs on this branch since `since` ended on an infrastructure failure — the deferral count a new failure adds one to. `excludeRunId` is the run that just closed: it is already `failed` in the table, so a count that kept it would report every first failure as the second. */
  priorInfraFailures(
    repo: string,
    branch: string,
    since: Date,
    excludeRunId: string,
  ): Promise<number>;
  /** Infrastructure failures a ticket may absorb within a day before it parks; `LORE_LOOP_INFRA_DEFERRALS`, default 3. */
  maxInfraDeferrals: number;
}

/** Terminal outcomes that are NOT failures — everything else blocks the ticket. */
const CLEAN_OUTCOMES = new Set(["completed", "lease_held"]);

/** The loop's terminal hook (FR2 re-arm + FR8 blocked tickets): a blocked/errored ticket gets `lore:blocked` (ineligible under FR1) plus a comment naming the failure, PR left open; a ticket the definition-of-done step found already resolved is closed with the reason, PR included; the re-arm always happens even when the issue write fails, so one bad ticket never freezes the backlog. */
export async function handleLoopRunClosed(
  run: ClosedLoopRun,
  outcome: string,
  reason: string | undefined,
  deps: LoopRunClosedDeps,
): Promise<void> {
  if (run.blueprintName !== "implementation-loop") {
    return;
  }

  try {
    await settleIssue(run, outcome, reason, deps);
  } catch (err) {
    console.error(
      `[implementation-loop] issue settling for ${run.id} failed: ${(err as Error).message}`,
    );
  }
  await deps.emitTick(run.repo);
}

async function settleIssue(
  run: ClosedLoopRun,
  outcome: string,
  reason: string | undefined,
  deps: LoopRunClosedDeps,
): Promise<void> {
  const verdict = await parkVerdict(run, outcome, reason, deps);

  if (!verdict) {
    return;
  }
  recordLoopTicket(run.repo, ticketResultOf(verdict), run.lineHash);

  if (verdict.resolved) {
    await closeResolvedIssue(run, verdict.resolved, deps);

    return;
  }

  if (verdict.unclear) {
    recordTicketParkedUnclear(run.repo, verdict.unclear);
  }

  await holdTicket(run, verdict, deps);
}

/** What a verdict does to the ticket, as the loop's ticket counter names it. */
export function ticketResultOf(verdict: ParkVerdict): LoopTicketResult {
  if (verdict.resolved) {
    return "closed_done";
  }

  if (verdict.requeued) {
    return "requeued";
  }

  return verdict.deferral ? "deferred" : "parked";
}

/** The ticket stays open and unworked: its task keeps why, and the issue is requeued for when its paused loop resumes, deferred to the next tick, or parked for a human. */
async function holdTicket(
  run: ClosedLoopRun,
  verdict: ParkVerdict,
  deps: LoopRunClosedDeps,
): Promise<void> {
  if (run.taskId) {
    await deps.recordWhy(run.taskId, verdict.why);
  }

  if (verdict.requeued) {
    await commentRequeue(run, deps);

    return;
  }

  if (verdict.deferral) {
    await commentDeferral(run, verdict.deferral, deps);

    return;
  }
  await markIssueBlocked(run, verdict, deps);
}

async function parkVerdict(
  run: ClosedLoopRun,
  outcome: string,
  reason: string | undefined,
  deps: LoopRunClosedDeps,
): Promise<ParkVerdict | null> {
  if (!CLEAN_OUTCOMES.has(outcome)) {
    return await erroredVerdict(run, outcome, reason, deps);
  }
  const routed = await parkedVisit(run, deps);

  return routed
    ? {
        why: describeParked(run, routed),
        askForRewrite: declined(routed),
        unclear: unclearOf(routed),
        resolved: dodResolvedReason(routed.failureDetail) ?? undefined,
      }
    : null;
}

/** How the parking comment names what happened, per node. */
function describeParked(run: ClosedLoopRun, routed: StationVisit): string {
  return nodeIdsOfType(run, "pr_review").has(routed.nodeId)
    ? describeReviewNotReady(routed.outcome ?? "", argReason(run))
    : describeDeclined(routed);
}

/** The review node's two endings keep their established wording (FR8). */
function describeReviewNotReady(
  outcome: string,
  reason: string | undefined,
): string {
  const detail = reason ? ` (${reason})` : "";
  const why =
    outcome === "failed"
      ? "review threads stayed unresolved after the address round-trip"
      : "its build stayed red after the repair attempts were spent";

  return `the pull request was not ready${detail}: ${why}`;
}

/** A node that ended anywhere but the review node: the node's own words first when it left any. */
function describeDeclined(routed: StationVisit): string {
  const detail = routed.failureDetail ? `: ${routed.failureDetail}` : "";

  if (declined(routed)) {
    return `the definition-of-done step ${describeUnclear(unclearOf(routed))}${detail}`;
  }

  return routed.outcome === "failed"
    ? `the \`${routed.nodeId}\` step reported it was stuck${detail}`
    : `the \`${routed.nodeId}\` step ended \`${routed.outcome}\`${detail}`;
}

function argReason(run: ClosedLoopRun): string | undefined {
  return typeof run.args.reason === "string" ? run.args.reason : undefined;
}

// Success into the retrospective is the ticket reaching review; anything else is a park. Blocking on every non-success (not only `failed`) is what stops a re-armed run's `iteration_max` from resetting and cycling unbounded across runs.
async function parkedVisit(
  run: ClosedLoopRun,
  deps: LoopRunClosedDeps,
): Promise<StationVisit | null> {
  const routed = routedIntoRetrospective(
    run,
    await deps.listStationRuns(run.id),
  );

  return routed && routed.outcome !== "success" ? routed : null;
}

function declined(routed: StationVisit): boolean {
  return (
    unclearOf(routed) !== undefined ||
    (routed.nodeId === "dod" && routed.outcome === "changes_requested")
  );
}

function unclearOf(routed: StationVisit): UnclearReason | undefined {
  return routed.nodeId === "dod" ? unclearReasonOf(routed.outcome) : undefined;
}

async function markIssueBlocked(
  run: ClosedLoopRun,
  verdict: ParkVerdict,
  deps: LoopRunClosedDeps,
): Promise<void> {
  const issueNumber = await issueNumberOf(run, deps);

  if (!issueNumber) {
    return;
  }

  if (run.source !== "plan") {
    await deps.addLabel(run.repo, issueNumber, LORE_BLOCKED_LABEL);
  }
  await deps.comment(run.repo, issueNumber, blockedComment(run, verdict));
}

// Nothing to implement: the ticket closes with the reason instead of parking for a human, and the draft PR — an empty branch — goes with it (FR8). Run e0b9e349 parked #1948 as failed fourteen minutes after #2064 had merged its fix.
async function closeResolvedIssue(
  run: ClosedLoopRun,
  resolved: string,
  deps: LoopRunClosedDeps,
): Promise<void> {
  const issueNumber = await issueNumberOf(run, deps);

  if (!issueNumber) {
    return;
  }

  await deps.comment(run.repo, issueNumber, resolvedComment(run, resolved));
  await deps.closeIssue(run.repo, issueNumber);

  if (typeof run.args.pr_number === "number") {
    await deps.closePr(run.repo, run.args.pr_number);
  }
}

async function issueNumberOf(
  run: ClosedLoopRun,
  deps: LoopRunClosedDeps,
): Promise<number | null> {
  const issueNumber = run.taskId
    ? await deps.getTaskIssueNumber(run.taskId)
    : null;

  if (!issueNumber) {
    console.warn(
      `[implementation-loop] run ${run.id} ended with a verdict but no issue to mark`,
    );
  }

  return issueNumber;
}

function resolvedComment(run: ClosedLoopRun, resolved: string): string {
  const prLine =
    typeof run.args.pr_url === "string"
      ? `\n\nIts pull request is closed unmerged, since the branch carries no change: ${run.args.pr_url}`
      : "";

  return (
    `Lore's implementation loop is closing this ticket as already resolved: ${resolved}.` +
    `${prLine}\n\nReopen it if the claim still holds. Run: \`${run.id}\``
  );
}

/** What a loop-ready ticket needs, said once, only when the definition-of-done step is the one that declined. */
const REWRITE_ASK =
  "\n\nTo re-queue it for the loop, rewrite the ticket around a claim that can be stated as a test that fails today — what should be observably true afterwards that is not true now. A decision, a diagnosis, or an operator action is not something a round can write a red test for.";

function blockedComment(run: ClosedLoopRun, verdict: ParkVerdict): string {
  const prLine =
    typeof run.args.pr_url === "string"
      ? `\n\nThe pull request stays open for a human: ${run.args.pr_url}`
      : "";
  const ask = verdict.askForRewrite ? REWRITE_ASK : "";

  return (
    `${LOOP_PARKING_PREFIX} ${verdict.why}.` +
    `${prLine}${ask}\n\n${requeueLine(run)} Run: \`${run.id}\``
  );
}

/** A backlog ticket is picked again once its label is gone; a plan's task only when its task is retried. */
function requeueLine(run: ClosedLoopRun): string {
  return run.source === "plan"
    ? "Retry its task to run it again."
    : `Remove the \`${LORE_BLOCKED_LABEL}\` label to re-queue it.`;
}
