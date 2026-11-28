import type { Pool } from "pg";
import { floorPlanVerbs } from "../../../work/plans/floor-plan-verbs.js";
import { floorIfConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { projectFor } from "../../../outbound/project-boot.js";
import { servedActingEnv } from "../../http/acting-env.js";
import {
  type FloorPlanDeps,
  type PlanFloor,
} from "../../../work/plans/floor-plan-line.js";
import type {
  PlanSubject,
  PlanVerbs,
} from "../../../work/plans/plan-engine.js";
import {
  planSnapshot,
  type PlanFilePorts,
} from "../../../work/plans/plan-file.js";
import { ensureSpecBranch } from "@re-cinq/lore-shared/feature-planning/spec-branch.js";
import { pgRefineAsks } from "../../../work/plans/refine-asks-pg.js";
import { pgPlanStories } from "../../../work/plans/plan-stories-pg.js";
import type { PlanApprover } from "../../../work/plans/plan-approval.js";
import type { PlanMeta } from "@re-cinq/planning-document";

/** What a plan route needs to run a verb on the floor; a test hands in doubles for what production reads from the environment and the repo's GitHub App. */
export interface PlanVerbSeams {
  /** The live plan, which the floor's run downloads as plan.md; the plans registration supplies it. */
  livePlan?: PlanFilePorts["livePlan"];
  /** The floor the verbs run on, with doubles for every GitHub and database port beside it; the deployment's own when absent. */
  floorDeps?: FloorPlanDeps;
  /** The floor alone, under the deployment's own GitHub and database ports; the configured one when absent. */
  floor?: PlanFloor;
  /** The pool a Refine ask is recorded on. lore-api builds its own in index.ts and never calls initPool(), so the shared getPool() throws here; the plans registration supplies this one. */
  pool?: () => Pool;
  /** The plan lifecycle service (approve, reopen, spec-work etc.); only needed at request time, not at route construction. */
  service?: PlanApprover & { reopenPlan(planId: string): Promise<PlanMeta> };
  /** Answers as failed a Refine ask no agent ever took up; run when the plan's page opens. */
  clearStaleAsks?: (plan: StalePlan) => Promise<unknown>;
}

import type { StalePlan } from "../../../work/plans/stale-refine-asks.js";

const NO_FLOOR = "plans need the external floor, and this deployment has none";
const NO_LIVE_PLAN = "the plan verbs on the floor need the live plan";
const NO_POOL =
  "recording a Refine ask needs the pool the plans registration supplies";

/** The verbs of a plan's planning line. Every planning line runs on the external floor (ADR-049), so a deployment with none answers 503. */
export async function planVerbsFor(
  plan: PlanSubject,
  seams: PlanVerbSeams = {},
  startedBy?: number,
): Promise<PlanVerbs> {
  const { livePlan } = seams;
  const floor = floorOf(seams);

  enforceTrue(floor, apiError(503), NO_FLOOR);
  enforceTrue(livePlan, Error, NO_LIVE_PLAN);
  const deps =
    seams.floorDeps ?? deploymentFloorDeps(plan.repo, floor, poolOf(seams));

  return floorPlanVerbs(
    startedBy === undefined ? deps : { ...deps, startedBy },
    liveSnapshots(livePlan),
  );
}

function floorOf(seams: PlanVerbSeams): PlanFloor | null {
  return seams.floorDeps?.floor ?? seams.floor ?? floorIfConfigured();
}

/** The plan as a spec pass is handed it, its blocks cited under the deployment's web UI. */
function liveSnapshots(livePlan: PlanFilePorts["livePlan"]) {
  return (subject: PlanSubject) =>
    planSnapshot(subject, { livePlan }, process.env.LORE_UI_URL);
}

// asserts rather than defaults: a Refine recorded on the wrong pool throws at the ask, not at boot.
function poolOf(seams: PlanVerbSeams): () => Pool {
  const { pool } = seams;

  enforceTrue(pool, Error, NO_POOL);

  return pool;
}

// GitHub is reached as whoever asked (FR-290): with the person's own token while a person's request is served, as the App for any other caller. Read once per verb and only when a port is used, so a verb that asks GitHub nothing needs no stored token.
function deploymentFloorDeps(
  repo: string,
  floor: PlanFloor,
  pool: () => Pool,
): FloorPlanDeps {
  const project = once(async () =>
    projectFor(repo, await servedActingEnv(pool())),
  );
  const pulls = async () => (await project()).pulls;

  return {
    floor,
    specBranch: async (plan) => ensureSpecBranch((await project()).repo, plan),
    baseBranch: async () => (await project()).repo.defaultBranch(),
    specPrState: async (_repo, prNumber) =>
      (await (await pulls()).get(prNumber))?.state ?? null,
    pulls: reviewReads(pulls),
    recordRefineAsk: (ask) => pgRefineAsks(pool).record(ask),
    savedStory: (planId) => pgPlanStories(pool).saved(planId),
  };
}

function reviewReads(
  pulls: () => Promise<FloorPlanDeps["pulls"]>,
): FloorPlanDeps["pulls"] {
  return {
    listReviewThreads: async (pr) => (await pulls()).listReviewThreads(pr),
    listComments: async (pr) => (await pulls()).listComments(pr),
    listReviews: async (pr) => (await pulls()).listReviews(pr),
  };
}

function once<T>(make: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | undefined;

  return () => (made ??= make());
}
