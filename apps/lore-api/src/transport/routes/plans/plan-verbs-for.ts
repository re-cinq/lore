import type { Pool } from "pg";
import type { PlanMeta } from "@re-cinq/planning-document";
import type { Project } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { floorConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
import { createGraphlessProject } from "@re-cinq/lore-shared/project/graphless-project.js";
import type { FloorPlanDeps } from "@re-cinq/lore-shared/project/plans/floor-plan-line.js";
import {
  repoPlanVerbs,
  type SnapshotOf,
} from "@re-cinq/lore-shared/project/plans/floor-plan-verbs.js";
import type { PlanVerbs } from "@re-cinq/lore-shared/project/plans/plan-engine.js";
import type {
  PlanGitHub,
  PlanVerbsHandIn,
} from "@re-cinq/lore-shared/project/plans/plans.js";
import type { RunsPort } from "@re-cinq/lore-shared/project/runs/runs-port.js";
import { projectFor, projectOn } from "../../../outbound/project-boot.js";
import { servedActingEnv } from "../../http/acting-env.js";
import {
  planSnapshot,
  type PlanFilePorts,
} from "../../../work/plans/plan-file.js";
import type { PlanApprover } from "../../../work/plans/plan-approval.js";
import type { StalePlan } from "../../../work/plans/stale-refine-asks.js";

/** What a plan route needs to run a verb on the floor; a test hands in doubles for what production reads from the environment and the repo's GitHub App. */
export interface PlanVerbSeams {
  /** The live plan, which the floor's run downloads as plan.md; the plans registration supplies it. */
  livePlan?: PlanFilePorts["livePlan"];
  /** The floor the verbs run on, with doubles for every GitHub and database port beside it; the deployment's own when absent. */
  floorDeps?: FloorPlanDeps;
  /** The floor alone, under the deployment's own GitHub and database ports; the configured one when absent. */
  floor?: RunsPort;
  /** The pool the repository's Project reads its plans, Refine asks and stories on, and a person's GitHub token is read from. lore-api builds its own in index.ts and never calls initPool(), so the shared getPool() throws here; the plans registration supplies this one. */
  pool?: () => Pool;
  /** The plan lifecycle service (approve, reopen, spec-work etc.); only needed at request time, not at route construction. */
  service?: PlanApprover & { reopenPlan(planId: string): Promise<PlanMeta> };
  /** Answers as failed a Refine ask no agent ever took up; run when the plan's page opens. */
  clearStaleAsks?: (plan: StalePlan) => Promise<unknown>;
}

const NO_FLOOR = "plans need the external floor, and this deployment has none";
const NO_LIVE_PLAN = "the plan verbs on the floor need the live plan";
const NO_POOL =
  "recording a Refine ask needs the pool the plans registration supplies";

/** The verbs of the repository's planning lines, reached through its `project.plans`, so a verb on a plan of another repository is refused 404. Every planning line runs on the external floor (ADR-049), so a deployment with none answers 503. */
export async function planVerbsFor(
  repo: string,
  seams: PlanVerbSeams = {},
  startedBy?: number,
): Promise<PlanVerbs> {
  const { livePlan, floorDeps } = seams;

  enforceTrue(
    floorDeps ?? seams.floor ?? floorConfigured(),
    apiError(503),
    NO_FLOOR,
  );
  enforceTrue(livePlan, Error, NO_LIVE_PLAN);
  const snapshotOf = liveSnapshots(livePlan);

  return floorDeps
    ? repoPlanVerbs(repo, withStarter(floorDeps, startedBy), snapshotOf)
    : projectPlanVerbs(repo, seams, { snapshotOf, startedBy });
}

async function projectPlanVerbs(
  repo: string,
  seams: PlanVerbSeams,
  handIn: Omit<PlanVerbsHandIn, "github">,
): Promise<PlanVerbs> {
  const pool = poolOf(seams);
  const project = await planProject(repo, pool(), seams.floor);

  return project.plans.verbs({ ...handIn, github: actingGitHub(repo, pool) });
}

function withStarter(deps: FloorPlanDeps, startedBy?: number): FloorPlanDeps {
  return startedBy === undefined ? deps : { ...deps, startedBy };
}

/** The repository's Project, its runs on the floor a test hands in or else on the deployment's own. */
function planProject(
  repo: string,
  pool: Pool,
  floor?: RunsPort,
): Promise<Project> {
  return floor
    ? createGraphlessProject(repo, {
        pool,
        service: "lore-api",
        providers: { runs: floor },
      })
    : projectOn(pool, repo);
}

/** The plan as a spec pass is handed it, its blocks cited under the deployment's web UI. */
function liveSnapshots(livePlan: PlanFilePorts["livePlan"]): SnapshotOf {
  return (subject) =>
    planSnapshot(subject, { livePlan }, process.env.LORE_UI_URL);
}

// asserts rather than defaults: a Refine recorded on the wrong pool throws at the ask, not at boot.
function poolOf(seams: PlanVerbSeams): () => Pool {
  const { pool } = seams;

  enforceTrue(pool, Error, NO_POOL);

  return pool;
}

// GitHub is reached as whoever asked (FR-290): with the person's own token while a person's request is served, as the App for any other caller. Read once per verb and only when a verb reaches GitHub, so a verb that asks GitHub nothing needs no stored token.
function actingGitHub(repo: string, pool: () => Pool): PlanGitHub {
  let acting: Promise<Project> | undefined;

  return async () => {
    acting ??= servedActingEnv(pool()).then((env) => projectFor(repo, env));
    const { repo: files, pulls } = await acting;

    return { repo: files, pulls };
  };
}
