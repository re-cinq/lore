// The plan routes' verbs over the floor (ADR-049): each one briefs the round it asks for and hands the plan's markdown to it, then the line verbs report to wherever the run is waiting.

import {
  approvedBrief,
  draftBrief,
  refineAllBrief,
  refineBrief,
  sketchBrief,
  type OpenFinding,
  type RefineRequest,
} from "./plan-briefs.js";
import {
  askFloorRefine,
  reworkFloorSpec,
  sketchFloorPlan,
  validateFloorPlan,
} from "./floor-plan-by-hand.js";
import type { RefineSection } from "./refine-asks.js";
import { floorPlanLineState } from "./floor-plan-runs.js";
import { reopenWhenAuthorWaits } from "./planning-line.js";
import type {
  PlanContentVerbs,
  PlanSubject,
  PlanVerbs,
} from "./plan-engine.js";
import {
  approveFloorPlan,
  decideFloorApproval,
  keyOf,
  reopenFloorPlan,
  startFloorDrafting,
  startFloorSpecWork,
  type FloorPlanDeps,
  type FloorPlanMarkdown,
} from "./floor-plan-line.js";
import type { CitablePlan } from "../../../domain/feature-planning/plan-coverage.js";
import { apiError } from "../../../lib/api-error.js";
import { enforceTrue } from "../../../lib/enforce.js";

/** The plan as a round's run is handed it: its markdown, the findings standing on it and the blocks a spec must cite, read together. */
export interface PlanSnapshot {
  planMarkdown: string;
  /** The findings standing on the plan, which the pass is asked to fix. Absent where the caller read the plan before this existed. */
  openFindings?: readonly OpenFinding[];
  /** Absent where the deployment names no web UI: a citation needs the plan's page to point at. */
  citablePlan?: CitablePlan;
}

export type SnapshotOf = (plan: PlanSubject) => Promise<PlanSnapshot>;

/** The verbs of one repository's planning line: a plan of another repository is refused 404, as one Lore does not have, before anything is read or started. */
export function repoPlanVerbs(
  repo: string,
  deps: FloorPlanDeps,
  snapshotOf: SnapshotOf,
): PlanVerbs {
  return ownedVerbs(floorPlanVerbs(deps, snapshotOf), ownedBy(repo));
}

function ownedVerbs(
  verbs: PlanVerbs,
  own: ReturnType<typeof ownedBy>,
): PlanVerbs {
  return {
    draft: own(verbs.draft),
    refine: own(verbs.refine),
    refineAll: own(verbs.refineAll),
    approvalDecision: own(verbs.approvalDecision),
    handOverApproved: own(verbs.handOverApproved),
    reopen: own(verbs.reopen),
    openForAuthor: own(verbs.openForAuthor),
    startSpecWork: own(verbs.startSpecWork),
    reworkSpec: own(verbs.reworkSpec),
    validate: own(verbs.validate),
    sketch: own(verbs.sketch),
  };
}

function ownedBy(repo: string) {
  return <Rest extends unknown[], Answer>(
      verb: (plan: PlanSubject, ...rest: Rest) => Promise<Answer>,
    ) =>
    async (plan: PlanSubject, ...rest: Rest): Promise<Answer> => {
      enforceTrue(plan.repo === repo, apiError(404), "plan not found");

      return verb(plan, ...rest);
    };
}

/** The plan routes' verbs over the floor; the plan is read from where the live plan is, for the verbs that hand it to the run. */
export function floorPlanVerbs(
  deps: FloorPlanDeps,
  snapshotOf: SnapshotOf,
): PlanVerbs {
  return { ...markdownVerbs(deps, snapshotOf), ...lineVerbs(deps) };
}

function markdownVerbs(
  deps: FloorPlanDeps,
  snapshotOf: SnapshotOf,
): PlanContentVerbs {
  // The brief is written FROM the snapshot the run is handed, so what it says of the plan's findings and what the pod downloads are the one read.
  const briefed = async (plan: PlanSubject, briefOf: BriefOf) => {
    const snapshot = await snapshotOf(plan);

    return { plan, ...snapshot, brief: briefOf(snapshot) };
  };

  return {
    ...draftingVerbs(deps, briefed),
    ...refiningVerbs(deps, briefed),
    sketch: sketchVerb(deps, briefed),
    ...approvalVerbs(deps, briefed),
  };
}

/** The verb a plan still being written serves first: the draft. */
function draftingVerbs(
  deps: FloorPlanDeps,
  briefed: Briefed,
): Pick<PlanContentVerbs, "draft"> {
  return {
    draft: async (plan, request) =>
      startFloorDrafting(
        deps,
        await briefed(plan, draftBriefOf(plan, request.known)),
      ),
  };
}

/** One section's Refine, and Refine all over the sections a person's answers settled. */
function refiningVerbs(
  deps: FloorPlanDeps,
  briefed: Briefed,
): Pick<PlanContentVerbs, "refine" | "refineAll"> {
  return {
    refine: async (plan, refine) => {
      await askFloorRefine(deps, {
        ...(await briefed(plan, refineBriefOf(plan, refine))),
        sections: [refine],
        actor: refine.actor,
      });
    },
    refineAll: async (plan, { actor, sections }) =>
      askFloorRefine(deps, {
        ...(await briefed(plan, refineAllBriefOf(plan, sections))),
        sections,
        actor,
      }),
  };
}

/** The sketch agent over a plan still being written: a run opened for it alone is briefed to draw. */
function sketchVerb(
  deps: FloorPlanDeps,
  briefed: Briefed,
): PlanContentVerbs["sketch"] {
  return async (plan, actor) =>
    sketchFloorPlan(deps, {
      ...(await briefed(plan, () => sketchBrief(plan))),
      actor,
    });
}

const draftBriefOf =
  (plan: PlanSubject, known: string): BriefOf =>
  (seen) =>
    draftBrief(plan, known, seen.openFindings);

const refineBriefOf =
  (plan: PlanSubject, refine: RefineRequest): BriefOf =>
  (seen) =>
    refineBrief(plan, refine, seen.openFindings);

const refineAllBriefOf =
  (plan: PlanSubject, sections: RefineSection[]): BriefOf =>
  (seen) =>
    refineAllBrief(plan, sections, seen.openFindings);

/** The two verbs an approved plan's own brief serves: handing it over, and a fresh pass over specs it already has. */
function approvalVerbs(
  deps: FloorPlanDeps,
  briefed: Briefed,
): Pick<PlanContentVerbs, "handOverApproved" | "startSpecWork"> {
  return {
    handOverApproved: async (plan) => {
      await approveFloorPlan(
        deps,
        await briefed(plan, () => approvedBrief(plan)),
      );
    },
    startSpecWork: async (plan) =>
      startFloorSpecWork(deps, await briefed(plan, () => approvedBrief(plan))),
  };
}

/** The round's brief, written from the plan as this read found it. */
type BriefOf = (snapshot: PlanSnapshot) => string;

type Briefed = (
  plan: PlanSubject,
  briefOf: BriefOf,
) => Promise<FloorPlanMarkdown>;

function lineVerbs(
  deps: FloorPlanDeps,
): Omit<PlanVerbs, keyof PlanContentVerbs> {
  return {
    approvalDecision: (plan) => decideFloorApproval(deps, plan),
    reopen: (plan, actor) => reopenFloorPlan(deps, plan, actor),
    openForAuthor: async (plan, reopen) =>
      reopenWhenAuthorWaits(
        await floorPlanLineState(deps.floor, keyOf(plan)),
        plan,
        reopen,
      ),
    reworkSpec: (plan, actor) => reworkFloorSpec(deps, { plan, actor }),
    validate: (plan, actor) => validateFloorPlan(deps, { plan, actor }),
  };
}
