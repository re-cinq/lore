// The plan verbs that ask the floor for one node by hand (ADR-049): the validate station over a draft, the sketch agent over its Prototype section, and the spec writer again while its PR waits. Each posts the start event the node declares and answers with the run it asked.

import { apiError } from "../../../lib/api-error.js";
import { enforceTrue } from "../../../lib/enforce.js";
import { floorPlanLineState, type FloorPlanLine } from "./floor-plan-runs.js";
import { askNode } from "../../floor/run-node-by-hand.js";
import {
  keyOf,
  lineBeforeStart,
  releaseLine,
  startPlanRun,
  type FloorPlanDeps,
  type FloorPlanMarkdown,
  type FloorRefineInput,
} from "./floor-plan-line.js";
import type { PlanSubject } from "./plan-engine.js";
import type { RefineRequest } from "./plan-briefs.js";
import type { PlanRef } from "./planning-line.js";
import type { RefineAsk } from "./refine-asks.js";
import { approvedRefineRefusal } from "./refine-refusal.js";
import { storeMarkdown } from "./plan-blobs.js";
import { PLAN_PROTOTYPE, PLAN_REFINE, PLAN_VALIDATE } from "./plan-run.js";
import { assertValidatable } from "./plan-validate.js";
import { PLAN_SKETCH } from "../../../domain/loops/answered-stations.js";
import {
  SPEC_PR_NOT_WAITING,
  assertReworkable,
  gatherOpenReview,
} from "./spec-rework.js";

/** The section the sketch agent owns: its Refine goes to that agent rather than the planning agent. */
const PROTOTYPE_SLOT = "prototype";

const REWRITE_EVENT = "node.rework.start";

export interface FloorPlanAsk {
  plan: PlanSubject;
  actor: string;
}

/** Starts a `plan-validate` run over a draft plan, refused while a planning run of the plan is open. The run's id. */
export async function validateFloorPlan(
  deps: FloorPlanDeps,
  { plan }: FloorPlanAsk,
): Promise<string> {
  assertValidatable(plan);

  return startPlanRun(deps, await lineBeforeStart(deps, plan), {
    plan,
    lineId: PLAN_VALIDATE,
  });
}

/** Runs the spec writer again in the same run while it waits on the spec PR: the floor cancels the open `merged` visit and reopens it afterwards. The run's id. */
export async function reworkFloorSpec(
  deps: FloorPlanDeps,
  { plan, actor }: FloorPlanAsk,
): Promise<string> {
  const line = await floorPlanLineState(deps.floor, keyOf(plan));

  enforceTrue(line !== null, apiError(409), SPEC_PR_NOT_WAITING);
  await gatherOpenReview(deps.pulls, assertReworkable(plan, line));

  await askNode(deps.floor, {
    event: REWRITE_EVENT,
    runId: line.lineId,
    actor,
  });

  return line.lineId;
}

/** Starts a `plan-prototype` run for the sketch agent to draw the plan's Prototype section; refused as a Refine is. The run's id. */
export async function sketchFloorPlan(
  deps: FloorPlanDeps,
  { plan, planMarkdown, brief }: FloorPlanMarkdown & { actor: string },
): Promise<string> {
  return startPrototype(deps, await refinableLine(deps, plan), {
    plan,
    planMarkdown,
    brief,
  });
}

/** Writes the Refine ask down and starts its run: `plan-prototype` for the Prototype section, `plan-refine` for any other. Refused for an approved plan, whose sections its approval settled, and while a planning run of the plan is open, since two agents would edit the same blocks. */
export async function askFloorRefine(
  deps: FloorPlanDeps,
  { plan, planMarkdown, brief, refine }: FloorRefineInput,
): Promise<void> {
  const previous = await refinableLine(deps, plan);
  const run = { plan, planMarkdown, brief };

  await deps.recordRefineAsk(askOf(plan, refine, brief));

  if (refine.slot === PROTOTYPE_SLOT) {
    await startPrototype(deps, previous, run);

    return;
  }
  await startRefine(deps, previous, run);
}

/** The plan's line, once neither its approval nor an open planning run refuses a person's ask for an agent. */
async function refinableLine(
  deps: FloorPlanDeps,
  plan: PlanSubject,
): Promise<FloorPlanLine | null> {
  const line = await floorPlanLineState(deps.floor, keyOf(plan));

  enforceTrue(
    plan.status !== "approved",
    apiError(409),
    approvedRefineRefusal(line),
  );

  return releaseLine(deps, line);
}

async function startPrototype(
  deps: FloorPlanDeps,
  previous: FloorPlanLine | null,
  run: FloorPlanMarkdown,
): Promise<string> {
  return startPlanRun(deps, previous, {
    ...(await handedPlan(deps, run)),
    lineId: PLAN_PROTOTYPE,
    entry: PLAN_SKETCH,
  });
}

async function startRefine(
  deps: FloorPlanDeps,
  previous: FloorPlanLine | null,
  run: FloorPlanMarkdown,
): Promise<string> {
  return startPlanRun(deps, previous, {
    ...(await handedPlan(deps, run)),
    lineId: PLAN_REFINE,
  });
}

async function handedPlan(
  deps: FloorPlanDeps,
  { plan, planMarkdown, brief }: FloorPlanMarkdown,
) {
  return {
    plan,
    brief,
    planMd: await storeMarkdown(deps.floor, planMarkdown),
  };
}

function askOf(plan: PlanRef, refine: RefineRequest, brief: string): RefineAsk {
  const { slot, title, baseHash, inputs, uses } = refine;

  return { planId: plan.id, slot, title, baseHash, inputs, uses, brief };
}
