// The waits of lines that run on the external floor: a run parked on its `await-ci` or `await-pr` human station is judged by the same readers the Postgres-backed runs use, and the verdict is reported to the parked visit. A red build's failing checks ride along as produced values and as one file, the round brief, which is how the next agent is handed them.

import {
  brokenAcceptanceTest,
  brokenTestFeedbackOf,
} from "@re-cinq/lore-shared/backlog/acceptance-test-report.js";
import { LOOP_LINE } from "@re-cinq/lore-shared/backlog/floor-loop.js";
import {
  ANSWERED_STATIONS,
  AWAIT_CI,
  AWAIT_MERGE,
  AWAIT_PR,
} from "@re-cinq/lore-shared/loops/answered-stations.js";
import type { floorClient } from "@re-cinq/lore-shared/floor/floor-client.js";
import { type RoundHandoff } from "@re-cinq/lore-shared/ci-wait/round-brief.js";
import { loreRepoOf } from "@re-cinq/lore-shared/floor/floor-items.js";
import { walkFloorRuns } from "@re-cinq/lore-shared/floor/floor-run-pages.js";
import { reportToVisit } from "@re-cinq/lore-shared/floor/floor-report.js";
import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { awaitPrEdgesReader, type AwaitPrEdges } from "./await-pr-edges.js";
import { producedOf, type BriefRound } from "./wait-produced.js";
import { awaitPrOutcome, isAwaitPrReason } from "./decide-ready.js";
import type { LoopRunSlice, ParkedReport } from "./sweep-contract.js";

/** The per-push wait: CI alone decides. */
const CI_NODE = AWAIT_CI;
/** The end-of-line wait: CI and review threads decide. */
const PR_NODE = AWAIT_PR;
/** The auto-merge loop's wait: CI, threads, Lore's review and the pull request's age decide. */
const MERGE_NODE = AWAIT_MERGE;
const WAIT_NODES: readonly string[] = [CI_NODE, PR_NODE, MERGE_NODE];

/** The floor lines that park on their pull request: every line the table of answered stations gives one of the waits. */
export const FLOOR_CI_WAIT_LINES: readonly string[] = Object.entries(
  ANSWERED_STATIONS,
)
  .filter(([, stations]) => stations.some((id) => WAIT_NODES.includes(id)))
  .map(([line]) => line);
const PULL_NUMBER = /\/pull\/(\d+)\/?$/;
const CLOSED_REASON = "the pull request was closed without merging";

type Floor = ReturnType<typeof floorClient>;
type RunView = Awaited<ReturnType<Floor["runs"]["list"]>>["items"][number];
type VisitView = Awaited<ReturnType<Floor["stationRuns"]["list"]>>[number];
type Report = Parameters<typeof reportToVisit>[2];

export interface CiWaitFloor {
  runs: Pick<Floor["runs"], "list" | "cancel">;
  lines: Pick<Floor["lines"], "version">;
  stationRuns: Pick<Floor["stationRuns"], "list">;
  events: Pick<Floor["events"], "post">;
  blobs: Pick<Floor["blobs"], "put">;
}

type Judge = (run: LoopRunSlice) => Promise<ParkedReport | null>;

export interface FloorCiWaitDeps {
  floor: CiWaitFloor;
  /** The CI verdict for a run parked on `await-ci`, or null while there is nothing to tell it. */
  judge: Judge;
  /** The verdict for a run parked on `await-pr`: CI and the review threads. */
  judgePr: Judge;
  /** The verdict for a run parked on `await-merge`. */
  judgeMerge: Judge;
  prState(repo: string, prNumber: number): Promise<PullRef["state"] | null>;
  /** Narrows the sweep to the waits it answers for; absent, every parked wait is judged. A pull request's event judges only its own run's wait. */
  only?(wait: { repo: string; prNumber: number }): boolean;
}

interface CiWait {
  run: LoopRunSlice;
  visitId: string;
  nodeId: string;
  prNumber: number;
  lineId: string;
  lineHash: string;
  handoff: RoundHandoff | null;
  /** An earlier visit produced a round_brief that a green verdict must clear. */
  staleBrief: boolean;
}

type Settled = "resumed" | "blocked" | "waiting" | "closed";

export async function floorCiWaitSweep(deps: FloorCiWaitDeps): Promise<string> {
  const waits = (await parkedCiWaits(deps.floor)).filter(
    (wait) =>
      deps.only?.({ repo: wait.run.repo, prNumber: wait.prNumber }) ?? true,
  );
  const awaitPrEdges = awaitPrEdgesReader(deps.floor.lines);
  const tally = { resumed: 0, blocked: 0, waiting: 0, closed: 0, errors: 0 };

  for (const wait of waits) {
    try {
      tally[await settle(deps, wait, awaitPrEdges)]++;
    } catch (err) {
      tally.errors++;
      console.error(
        `[pr-ready-check] floor run ${wait.run.id}: ${errorMessage(err)}`,
      );
    }
  }

  return summaryOf(waits.length, tally);
}

async function parkedCiWaits(floor: CiWaitFloor): Promise<CiWait[]> {
  const pages = await Promise.all(FLOOR_CI_WAIT_LINES.map(openRunsOf(floor)));
  const runs = pages.flat();
  const waits = await Promise.all(
    runs.map(async (run) =>
      ciWaitOf(run, await floor.stationRuns.list({ run: run.id })),
    ),
  );

  return waits.filter((wait) => wait !== null);
}

/** Every page of a line's open runs: a run parked past the first page is judged like any other. A walk the page cap stopped short still judges the runs it read, since a wait left unjudged only waits for the next sweep. */
function openRunsOf(floor: CiWaitFloor) {
  return async (line: string): Promise<RunView[]> => {
    const openRuns: RunView[] = [];

    await walkFloorRuns(floor.runs, { line, open: true }, (page) => {
      openRuns.push(...page);

      return false;
    });

    return openRuns;
  };
}

function ciWaitOf(run: RunView, visits: VisitView[]): CiWait | null {
  const newest = visits.findLast((visit) => WAIT_NODES.includes(visit.nodeId));
  const prNumber = prNumberOf(visits) ?? startPrNumberOf(run);

  if (newest?.report !== null || prNumber === null) {
    return null;
  }

  return {
    visitId: newest.id,
    nodeId: newest.nodeId,
    prNumber,
    lineId: run.lineId,
    lineHash: run.lineHash,
    handoff: handoffOf(visits),
    staleBrief: producedLast(visits, "round_brief") !== undefined,
    run: sliceOf(run, waitArgsOf(prNumber, visits)),
  };
}

/** What the judge reads beside the run: its pull request, the reviews an earlier brief handed a fix, and the sha CI last reported red. */
function waitArgsOf(
  prNumber: number,
  visits: VisitView[],
): Record<string, unknown> {
  return {
    pr_number: prNumber,
    ...readReviewsOf(visits),
    ...lastRedSha(visits),
    ...declinedSha(visits),
  };
}

/** The head fix-review last answered changes_requested on, read from the await-pr visit that sent it there: a wait on that same head has nothing new for another visit. */
function declinedSha(visits: VisitView[]): {
  fix_review_declined_sha?: string;
} {
  const at = visits.findLastIndex(
    ({ nodeId, report }) =>
      nodeId === "fix-review" && report?.outcome === "changes_requested",
  );
  const priorWaits = visits
    .slice(0, Math.max(at, 0))
    .filter(({ nodeId }) => nodeId === PR_NODE);
  const sha = producedLast(priorWaits, "review_feedback_sha");

  return at >= 0 && sha ? { fix_review_declined_sha: sha } : {};
}

/** A floor run as the readers that judge a Postgres-walked run take it. */
function sliceOf(run: RunView, args: Record<string, unknown>): LoopRunSlice {
  return {
    id: run.id,
    blueprintName: run.lineId,
    repo: loreRepoOf(run.repo),
    status: "running",
    args,
    graph: null,
  };
}

function prNumberOf(visits: VisitView[]): number | null {
  const url = producedLast(visits, "pr_url");
  const digits = url ? PULL_NUMBER.exec(url)?.[1] : undefined;

  return digits ? Number(digits) : null;
}

/** A line started on a pull request names it in its start items rather than producing it. */
function startPrNumberOf(run: RunView): number | null {
  const url = (run.startItems as Partial<Record<string, { ref?: string }>>)
    .pr_url?.ref;
  const digits = url ? PULL_NUMBER.exec(url)?.[1] : undefined;

  return digits ? Number(digits) : null;
}

/** The sha the last red verdict was reported for, which is what tells a repair that moved nothing from one that pushed. */
function lastRedSha(visits: VisitView[]): { ci_feedback_sha?: string } {
  const sha = producedLast(visits, "ci_feedback_sha");

  return sha ? { ci_feedback_sha: sha } : {};
}

/** The body reviews an earlier wait of this run handed a fix in its brief: a review is settled by the fix that read it, not by a later push. */
function readReviewsOf(visits: VisitView[]): { read_review_ids?: number[] } {
  const ids = readReviewIds(visits);

  return ids.length > 0 ? { read_review_ids: ids } : {};
}

function readReviewIds(visits: VisitView[]): number[] {
  return visits
    .flatMap(({ report }) => report?.produced?.people_review_ids ?? [])
    .flatMap((raw) => {
      try {
        const ids: unknown = JSON.parse(raw);

        return Array.isArray(ids)
          ? ids.filter((id): id is number => typeof id === "number")
          : [];
      } catch {
        return [];
      }
    });
}

/** What the last round said it did and left, when a round has reported one. */
function handoffOf(visits: VisitView[]): RoundHandoff | null {
  const next = producedLast(visits, "tdd_next");

  return next ? { next, done: producedLast(visits, "tdd_done") ?? null } : null;
}

function producedLast(visits: VisitView[], name: string): string | undefined {
  return visits.flatMap(({ report }) => report?.produced?.[name] ?? []).at(-1);
}

async function settle(
  deps: FloorCiWaitDeps,
  wait: CiWait,
  awaitPrEdges: AwaitPrEdges,
): Promise<Settled> {
  const { floor } = deps;
  const state = await deps.prState(wait.run.repo, wait.prNumber);

  if (state === "closed") {
    await floor.runs.cancel(wait.run.id, CLOSED_REASON);

    return "closed";
  }
  const report =
    state === "merged" ? MERGED : await verdictOf(deps, wait, awaitPrEdges);

  if (!report) {
    return "waiting";
  }
  await reportToVisit(floor.events, wait.visitId, report);

  return report.outcome === "success" ? "resumed" : "blocked";
}

/** A pull request merged while it was still being read has nothing left to wait for. */
const MERGED: Report = { outcome: "success" };

async function verdictOf(
  deps: FloorCiWaitDeps,
  wait: CiWait,
  awaitPrEdges: AwaitPrEdges,
): Promise<Report | null> {
  const judged = await judgeFor(deps, wait.nodeId)(wait.run);

  if (!judged) {
    return null;
  }
  const produced = await producedOf(deps.floor, judged, roundOf(wait, judged));
  const broken = brokenTestOf(wait, judged);

  if (broken) {
    return brokenTestReport(deps.floor, broken, produced);
  }
  const outcome = await outcomeOf(wait, judged, awaitPrEdges);

  return Object.keys(produced).length > 0 ? { outcome, produced } : { outcome };
}

/** await-pr routes each blocked reason to its own fix station when the run's line version has an edge for it; a run on an older version, and every other wait, keeps the judged outcome. */
async function outcomeOf(
  wait: CiWait,
  judged: ParkedReport,
  awaitPrEdges: AwaitPrEdges,
): Promise<string> {
  const { reason } = judged.args;

  if (wait.nodeId !== PR_NODE || !isAwaitPrReason(reason)) {
    return judged.outcome;
  }
  const routed = awaitPrOutcome(reason);

  return (await awaitPrEdges(wait)).has(routed) ? routed : judged.outcome;
}

/** On the loop's per-push wait, the CI line that shows an acceptance test which could not run (specs/external-floor FR12.24); the line's await-ci sends that back to the definition of done, and no other line has one. */
function brokenTestOf(wait: CiWait, judged: ParkedReport): string | null {
  const summary = judged.args.ci_failure_summary;
  const red = judged.outcome === "changes_requested";

  return red && onLoopCiWait(wait) && typeof summary === "string"
    ? brokenAcceptanceTest(summary)
    : null;
}

function onLoopCiWait({ nodeId, run }: CiWait): boolean {
  return nodeId === CI_NODE && run.blueprintName === LOOP_LINE;
}

async function brokenTestReport(
  floor: CiWaitFloor,
  broken: string,
  produced: Record<string, string>,
): Promise<Report> {
  const feedback = await floor.blobs.put(
    new TextEncoder().encode(brokenTestFeedbackOf(broken)),
    "text/markdown",
  );

  return {
    outcome: "test_broken",
    produced: { ...produced, dod_feedback: feedback.hash },
  };
}

function judgeFor(deps: FloorCiWaitDeps, nodeId: string): Judge {
  if (nodeId === MERGE_NODE) {
    return deps.judgeMerge;
  }

  return nodeId === PR_NODE ? deps.judgePr : deps.judge;
}

function roundOf(wait: CiWait, judged: ParkedReport): BriefRound {
  return { handoff: wait.handoff, clearsBrief: clearsBrief(wait, judged) };
}

/** A green verdict on a per-push or end-of-line wait overwrites a brief an earlier red verdict left in the run bag. */
function clearsBrief(
  { nodeId, staleBrief }: CiWait,
  judged: ParkedReport,
): boolean {
  return (
    staleBrief &&
    judged.outcome === "success" &&
    (nodeId === CI_NODE || nodeId === PR_NODE)
  );
}

function summaryOf(
  checked: number,
  tally: Record<Settled | "errors", number>,
): string {
  const base = `floor: checked ${checked}, resumed ${tally.resumed}, blocked ${tally.blocked}, waiting ${tally.waiting}, closed ${tally.closed}`;

  return tally.errors > 0 ? `${base}, errors ${tally.errors}` : base;
}
