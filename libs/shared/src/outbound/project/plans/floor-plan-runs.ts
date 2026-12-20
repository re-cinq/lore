import type { FloorClient, RunView, VisitView } from "@re-cinq/floor-client";
import { parseGitRef } from "../../floor/floor-items.js";
import type { ParkedTarget } from "../assembly-runs/parked-node.js";
import {
  PLAN_APPROVE,
  PLANNING_DEFINITION,
  PLANNING_LINES_IN_USE,
  type PlanLine,
} from "./plan-run.js";
import type { RunsOf } from "../runs/runs.js";
import { isOpen } from "../../floor/floor-run-pages.js";
import { startValueOf } from "../../floor/run-start-items.js";
import {
  PLAN_ANALYZE,
  PLAN_AUTHOR,
  PLAN_HANDBACK,
  PLAN_MERGED,
  PLAN_OPEN_SPEC_PR,
} from "../../../domain/loops/answered-stations.js";

export const AUTHOR_NODE = PLAN_AUTHOR;
export const MERGED_NODE = PLAN_MERGED;
const HANDBACK_NODE = PLAN_HANDBACK;
const SPEC_PR_NODE = PLAN_OPEN_SPEC_PR;
const ENTRY_NODE = PLAN_ANALYZE;
const PULL_NUMBER = /\/pull\/(\d+)\/?$/;

export interface PlanLineFloor {
  runsOf: RunsOf<"page">;
  stationRuns: Pick<FloorClient["stationRuns"], "list">;
}

/** A visit parked on a human station: the node a person answers, and the visit the answer is reported to. */
export interface ParkedVisit extends ParkedTarget {
  visitId: string;
}

/** The floor's answer to `PlanLine`: the same fields, with the parked visits carrying the id a report needs. `prUrl` is what `open-spec-pr` produced, and `branch` is what the run was started on. */
export interface FloorPlanLine extends Omit<
  PlanLine,
  "parkedAuthor" | "parkedMerged"
> {
  parkedAuthor: ParkedVisit | null;
  parkedMerged: ParkedVisit | null;
  /** The number of the user story the run was started for, as its `story_issue` start item; null when it names none. */
  storyIssue: number | null;
  /** The `started_by` the run was started with: how it records who began it; null on a run that names none. */
  starter: string | null;
  /** The version of the line the run walks: a run started before a node was added cannot be asked for it. */
  lineHash: string;
}

export interface PlanKey {
  repo: string;
  planId: string;
}

/** What the floor is asked for a plan's planning runs, newest first: `plan_id:<id>` belongs to the planning lines alone, so no line is named. */
export function planRunsFilter({ planId }: PlanKey) {
  return { subject: floorPlanSubject(planId) };
}

/** The floor's subject key for a plan: the line marks its `plan_id` argument as the subject, and the floor keys a run `<argument>:<value>`. Lore spells the same subject `plan:<id>` (`planSubject`), so a query crossing to the floor is translated rather than passed through. */
export function floorPlanSubject(planId: string): string {
  return `plan_id:${planId}`;
}

/** The plan's planning run, open if there is one and otherwise the newest; null before any started. */
export async function floorPlanLineState(
  floor: PlanLineFloor,
  key: PlanKey,
): Promise<FloorPlanLine | null> {
  const runs = await planRunsOf(floor, key);
  const run = runs.find(isOpen) ?? runs.at(0);

  return run ? lineOfRun(floor, run) : null;
}

/** The plan's newest run that wrote specs, whichever line: the one whose spec PR a later pass amends. */
export async function floorSpecLineState(
  floor: PlanLineFloor,
  key: PlanKey,
): Promise<FloorPlanLine | null> {
  const run = (await planRunsOf(floor, key)).find((candidate) =>
    [PLAN_APPROVE, PLANNING_DEFINITION].includes(candidate.lineId),
  );

  return run ? lineOfRun(floor, run) : null;
}

/** The repository's open planning runs, each read as a line: how a spec PR's close finds the run waiting for it. */
export async function openPlanLines(
  floor: PlanLineFloor,
  repo: string,
): Promise<FloorPlanLine[]> {
  const runs = await floor.runsOf(repo);
  const pages = await Promise.all(
    PLANNING_LINES_IN_USE.map((line) => runs.page({ line, open: true })),
  );

  return Promise.all(
    pages.flatMap((page) => page.items).map((run) => lineOfRun(floor, run)),
  );
}

/** The visit parked on `merged` in the run whose spec PR this is. */
export async function visitParkedOnSpecPr(
  floor: PlanLineFloor,
  pr: { repo: string; prNumber: number },
): Promise<ParkedVisit | null> {
  const lines = await openPlanLines(floor, pr.repo);
  const waiting = lines.find((line) => line.prNumber === pr.prNumber);

  return waiting?.parkedMerged ?? null;
}

/** The plan's runs on every planning line, newest first. */
async function planRunsOf(
  floor: PlanLineFloor,
  key: PlanKey,
): Promise<RunView[]> {
  const { items: runs } = await (
    await floor.runsOf(key.repo)
  ).page(planRunsFilter(key));

  return runs;
}

async function lineOfRun(
  floor: PlanLineFloor,
  run: RunView,
): Promise<FloorPlanLine> {
  return planLineOf(run, await floor.stationRuns.list({ run: run.id }));
}

export function planLineOf(run: RunView, visits: VisitView[]): FloorPlanLine {
  const open = isOpen(run);
  const prUrl = specPrUrlOf(visits);

  return {
    lineId: run.id,
    status: open ? "open" : "finished",
    outcome: run.outcome,
    prNumber: prNumberOf(prUrl),
    prUrl,
    branch: branchOf(run),
    open: open ? openNodeOf(visits) : null,
    ...waitsOf(run, visits),
    merged: visits.some(mergedSucceeded),
    storyIssue: storyIssueOf(run),
    starter: startValueOf(run, "started_by") ?? null,
    lineHash: run.lineHash,
  };
}

// Where an open run waits on a person: the author, the spec PR's merge, or a hand-back of the plan.
function waitsOf(run: RunView, visits: VisitView[]) {
  const open = isOpen(run);

  return {
    parkedAuthor: open ? parkedVisit(visits, AUTHOR_NODE) : null,
    parkedMerged: open ? parkedVisit(visits, MERGED_NODE) : null,
    handingBack: open && parkedVisit(visits, HANDBACK_NODE) !== null,
  };
}

// The newest visit of a node with no report yet is the one a person is answering; an older open one was passed by the walk.
function parkedVisit(visits: VisitView[], nodeId: string): ParkedVisit | null {
  const newest = visits.findLast((visit) => visit.nodeId === nodeId);

  return newest?.report === null
    ? {
        lineId: newest.runId,
        nodeId,
        iteration: newest.iteration,
        visitId: newest.id,
      }
    : null;
}

// Between two visits a run has none open; it is still on the node it last left, never on no node at all.
function openNodeOf(visits: VisitView[]): string {
  const newestOpen = visits.findLast((visit) => visit.report === null);

  return newestOpen?.nodeId ?? visits.at(-1)?.nodeId ?? ENTRY_NODE;
}

function mergedSucceeded({ nodeId, report }: VisitView): boolean {
  return nodeId === MERGED_NODE && report?.outcome === "success";
}

function specPrUrlOf(visits: VisitView[]): string | null {
  const urls = visits.flatMap(({ nodeId, report }) =>
    nodeId === SPEC_PR_NODE ? (report?.produced?.pr_url ?? []) : [],
  );

  return urls.at(-1) ?? null;
}

function prNumberOf(prUrl: string | null): number | null {
  const digits = prUrl ? PULL_NUMBER.exec(prUrl)?.[1] : undefined;

  return digits ? Number(digits) : null;
}

function storyIssueOf(run: RunView): number | null {
  const digits = startValueOf(run, "story_issue");

  return digits ? Number(digits) : null;
}

// A run started by hand may name no branch; the line then has none to report.
function branchOf(run: RunView): string | null {
  const ref = startValueOf(run, "repo");

  return ref?.includes("@") ? parseGitRef(ref).branch : null;
}
