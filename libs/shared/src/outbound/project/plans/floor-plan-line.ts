// A plan's planning line on the external floor (ADR-049): the same verbs planning-line.ts answers on Postgres, each a read of the plan's run and a report or start on the floor.

import type { FloorClient } from "@re-cinq/floor-client";
import {
  floorPlanLineState,
  floorSpecLineState,
  type PlanLineFloor,
  type FloorPlanLine,
} from "./floor-plan-runs.js";
import {
  fileItem,
  gitItem,
  personStart,
  scheduleStart,
  valueItem,
} from "../../floor/floor-items.js";
import { reportToVisit } from "../../floor/floor-report.js";
import { apiError } from "../../../lib/api-error.js";
import { enforceTrue } from "../../../lib/enforce.js";
import { PLAN_APPROVE, PLAN_CREATE } from "./plan-run.js";
import type { CitablePlan } from "../../../domain/feature-planning/plan-coverage.js";
import type { RunsOf } from "../runs/runs.js";
import { briefFor, openPrBrief, revisedBrief } from "./plan-briefs.js";
import type { PlanSubject } from "./plan-engine.js";
import {
  NOT_APPROVED,
  PLANNING_RUN_OPEN,
  SPEC_WORK_ENTRY,
  approvalDecisionOf,
  reopenActionOf,
  type ApprovalDecision,
  type PlanRef,
  type SpecPrState,
} from "./planning-line.js";
import type { RefineAsk, RefineSection } from "./refine-asks.js";
import type { PlanStories } from "./plan-stories.js";
import { storyOf } from "./plan-story.js";
import { type SpecReviewReads } from "./spec-rework.js";
import { storeCitable, storeMarkdown } from "./plan-blobs.js";

export interface PlanFloor extends PlanLineFloor {
  /** Reads and starts beyond `PlanLineFloor`'s: a plan's run is started on its repository. */
  runsOf: RunsOf<"page" | "start">;
  /** `cancel`: reopening a plan ends the spec work writing specs from it. */
  runs: Pick<FloorClient["runs"], "cancel">;
  lines: Pick<FloorClient["lines"], "version">;
  events: Pick<FloorClient["events"], "post">;
  blobs: Pick<FloorClient["blobs"], "put">;
}

export interface FloorPlanDeps {
  floor: PlanFloor;
  /** The plan's spec branch, made when missing: the branch the run is started on, which `spec-write` pushes and the spec PR opens from. */
  specBranch(plan: PlanRef): Promise<string>;
  /** The repository's default branch, which `plan-grounding` and `validate` clone as it stands when their visit opens. */
  baseBranch(plan: PlanRef): Promise<string>;
  /** What GitHub says of a spec PR now, so a later pass is briefed as the amendment it is; null when the PR is gone. */
  specPrState(repo: string, prNumber: number): Promise<SpecPrState>;
  pulls: SpecReviewReads;
  /** Writes the pending Refine down, where the agent and `plan-pass-end` read it. */
  recordRefineAsk(ask: RefineAsk): Promise<void>;
  /** The user story a person saved on the plan, which every run this line starts carries. */
  savedStory: PlanStories["saved"];
  /** The GitHub numeric id of the signed-in person whose request starts a run; absent where no person is behind the start. */
  startedBy?: number;
}

export interface FloorPlanMarkdown {
  plan: PlanSubject;
  planMarkdown: string;
  /** The blocks a spec statement must cite, read from the same plan as the markdown; absent where the deployment names no web UI to link them under. */
  citablePlan?: CitablePlan;
  /** What this round asks for, as the agent is told it: the draft's own brief, the section a Refine names, or which spec pass this is. Reading the plan cannot tell an agent which of its sections a person just clicked. */
  brief: string;
}

export interface FloorRefineInput extends FloorPlanMarkdown {
  /** The sections the ask names: one for a Refine, several for Refine all. */
  sections: RefineSection[];
  /** Who asked, as the floor records it on the visit the ask opens. */
  actor: string;
}

const REDRAWN = "redrawn on the current planning line";

/** The plan's newest line once it is free for a run of its own: a legacy `feature-planning` run waiting on its author is cancelled, the new run carrying its story; any other open planning run refuses. */
export async function releaseLine(
  deps: FloorPlanDeps,
  line: FloorPlanLine | null,
): Promise<FloorPlanLine | null> {
  const { runs } = deps.floor;

  if (line?.parkedAuthor) {
    await runs.cancel(line.lineId, REDRAWN);

    return line;
  }
  enforceNoOpenRun(line);

  return line;
}

function enforceNoOpenRun(line: FloorPlanLine | null): void {
  enforceTrue(
    !line || line.open === null,
    apiError(409, { runId: line?.lineId, run_id: line?.lineId }),
    PLANNING_RUN_OPEN,
  );
}

/** `releaseLine` for the plan's own newest line. */
export async function lineBeforeStart(
  deps: FloorPlanDeps,
  plan: PlanRef,
): Promise<FloorPlanLine | null> {
  return releaseLine(deps, await floorPlanLineState(deps.floor, keyOf(plan)));
}

/** Drafts the plan on a fresh `plan-create` run, refused while a planning run of the plan is open. The run's id. */
export async function startFloorDrafting(
  deps: FloorPlanDeps,
  { plan, planMarkdown, brief }: FloorPlanMarkdown,
): Promise<string> {
  const previous = await lineBeforeStart(deps, plan);

  return startPlanRun(deps, previous, {
    plan,
    planMd: await storeMarkdown(deps.floor, planMarkdown),
    brief,
    lineId: PLAN_CREATE,
  });
}

/** The refusal for an approval, before the plan's status flips. */
export async function decideFloorApproval(
  deps: FloorPlanDeps,
  plan: PlanSubject,
): Promise<ApprovalDecision> {
  return approvalDecisionOf(await floorPlanLineState(deps.floor, keyOf(plan)));
}

/** Starts the spec work of an approved plan on a `plan-approve` run, at the spec analysis. Either way the brief is the amendment one where the plan already has a spec PR, so a re-approval after a reopening revises those specs rather than writing over them. A planning run still open refuses, and the refusal comes back as the decision. */
export async function approveFloorPlan(
  deps: FloorPlanDeps,
  input: FloorPlanMarkdown,
): Promise<ApprovalDecision> {
  const line = await floorPlanLineState(deps.floor, keyOf(input.plan));
  const decision = approvalDecisionOf(line);

  if (decision.kind !== "refused") {
    await startSpecWorkAfter(deps, input, await releaseLine(deps, line));
  }

  return decision;
}

/** A fresh spec pass for an approved plan: after a failed pass, or to revise merged specs. */
export async function startFloorSpecWork(
  deps: FloorPlanDeps,
  input: FloorPlanMarkdown,
): Promise<string> {
  enforceTrue(input.plan.status === "approved", apiError(409), NOT_APPROVED);

  return startSpecWorkAfter(
    deps,
    input,
    await lineBeforeStart(deps, input.plan),
  );
}

// Specs an earlier pass already wrote are amended, never written over, whichever line that pass ran on.
async function startSpecWorkAfter(
  deps: FloorPlanDeps,
  input: FloorPlanMarkdown,
  previous: FloorPlanLine | null,
): Promise<string> {
  const specLine = await floorSpecLineState(deps.floor, keyOf(input.plan));

  return startSpecPass(deps, previous, await amended(deps, input, specLine));
}

/** A pass over specs an earlier one already wrote is briefed as the amendment it is: onto the branch of a spec PR still open, or onto what reached main. A plan reaching its specs for the first time keeps the approved brief it came with, and asks GitHub nothing, because the line names no PR. */
async function amended(
  deps: FloorPlanDeps,
  input: FloorPlanMarkdown,
  line: FloorPlanLine | null,
): Promise<FloorPlanMarkdown> {
  const prNumber = line?.prNumber ?? null;

  if (prNumber === null) {
    return input;
  }
  // Both halves come from GitHub, which is the one that knows: a spec PR can merge without its own node ever reporting it, and then the run's history would call a merged PR unmerged.
  const state = await deps.specPrState(input.plan.repo, prNumber);
  const brief = amendmentBrief(input.plan, prNumber, {
    open: state === "open",
    merged: state === "merged",
  });

  return brief === null ? input : { ...input, brief };
}

/** Which amendment a later pass is told it is making, or null when the earlier pass left nothing to amend. */
function amendmentBrief(
  plan: PlanSubject,
  prNumber: number,
  spec: { open: boolean; merged: boolean },
): string | null {
  if (spec.open) {
    return openPrBrief(plan, prNumber);
  }

  return spec.merged ? revisedBrief(plan, prNumber) : null;
}

/** The reason the floor is given for a run the reopening ends. */
const REOPENED = "the plan was reopened for writing";

/** Sends an open spec PR back to the author: the visit parked on `merged` reports changes_requested. A run the spec work is on is cancelled instead — it writes specs from a plan that is about to change, and the floor would otherwise join that run on the next approval rather than starting a fresh pass. A run already at its author, ended or never started needs neither. */
export async function reopenFloorPlan(
  deps: FloorPlanDeps,
  plan: PlanSubject,
  actor?: string,
): Promise<void> {
  const { floor } = deps;
  const action = reopenActionOf(await floorPlanLineState(floor, keyOf(plan)));

  if (action.kind === "report") {
    await reportToVisit(
      floor.events,
      action.parked.visitId,
      { outcome: "changes_requested" },
      actor,
    );
  }

  if (action.kind === "cancel") {
    await floor.runs.cancel(action.runId, REOPENED);
  }
}

export function keyOf(plan: PlanRef): { repo: string; planId: string } {
  return { repo: plan.repo, planId: plan.id };
}

async function startSpecPass(
  deps: FloorPlanDeps,
  line: FloorPlanLine | null,
  { plan, planMarkdown, citablePlan, brief }: FloorPlanMarkdown,
): Promise<string> {
  const planMd = await storeMarkdown(deps.floor, planMarkdown);
  const { plan_blocks: planBlocks } = await storeCitable(
    deps.floor,
    citablePlan,
  );

  return startPlanRun(deps, line, {
    plan,
    planMd,
    planBlocks,
    brief,
    lineId: PLAN_APPROVE,
    entry: SPEC_WORK_ENTRY,
  });
}

interface PlanRunStart {
  plan: PlanRef;
  lineId: string;
  /** The plan's markdown blob, for the lines that take it; validation reads the plan live. */
  planMd?: string;
  /** What this round asks for, when it asks for something. */
  brief?: string;
  /** The citable blocks' blob, on a spec pass whose plan came with them. */
  planBlocks?: string;
  entry?: string;
}

// A start that names an entry skips the nodes before it: the plan is settled, so the run opens at the spec analysis, or a person asked for one agent and the run opens at it.
export async function startPlanRun(
  deps: FloorPlanDeps,
  previous: FloorPlanLine | null,
  start: PlanRunStart,
): Promise<string> {
  const { plan, lineId, entry } = start;
  const storyIssue = storyOf(
    await deps.savedStory(plan.id),
    previous?.storyIssue,
  );
  const started = await (
    await deps.floor.runsOf(plan.repo)
  ).start(lineId, {
    startItems: await startItemsOf(deps, start, storyIssue, previous),
    ...(entry ? { entry } : {}),
  });

  return started.run.id;
}

/** What a planning run is started with: the spec branch to write on, the base the grounding and validation read, the plan, this round's brief and the user story the plan has, when it has one. */
async function startItemsOf(
  deps: FloorPlanDeps,
  { plan, planMd, planBlocks, brief }: PlanRunStart,
  storyIssue: number | null,
  previous: FloorPlanLine | null,
): Promise<Record<string, ReturnType<typeof valueItem>>> {
  return {
    ...(await planGitItems(deps, plan)),
    plan_id: valueItem(plan.id),
    plan_title: valueItem(plan.title),
    ...starterOf(previous, deps.startedBy),
    ...optionalPlanItems({ planMd, planBlocks, brief, storyIssue }, plan),
  };
}

async function planGitItems(deps: FloorPlanDeps, plan: PlanRef) {
  const [branch, base] = await Promise.all([
    deps.specBranch(plan),
    deps.baseBranch(plan),
  ]);

  return { repo: gitItem(plan.repo, branch), base: gitItem(plan.repo, base) };
}

// A start with no person behind it keeps the starter the line's last run recorded, so an approval does not turn a person's plan into a schedule's.
function starterOf(
  previous: FloorPlanLine | null,
  startedBy?: number,
): Record<"started_by", ReturnType<typeof valueItem>> {
  if (startedBy !== undefined) {
    return personStart(startedBy);
  }

  return previous?.starter
    ? { started_by: valueItem(previous.starter) }
    : scheduleStart();
}

function optionalPlanItems(
  { planMd, planBlocks, brief, storyIssue }: OptionalPlanItems,
  plan: PlanRef,
): Record<string, ReturnType<typeof valueItem>> {
  return {
    ...(planMd ? { plan_md: fileItem(planMd) } : {}),
    ...(brief ? { description: valueItem(briefFor(plan.repo, brief)) } : {}),
    ...(planBlocks ? { plan_blocks: fileItem(planBlocks) } : {}),
    ...(storyIssue ? { story_issue: valueItem(String(storyIssue)) } : {}),
  };
}

type OptionalPlanItems = Pick<
  PlanRunStart,
  "planMd" | "planBlocks" | "brief"
> & { storyIssue: number | null };
