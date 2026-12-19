import type { Request, ResponseToolkit, ServerRoute } from "@hapi/hapi";
import type { Pool } from "pg";
import { z } from "zod";
import { docName } from "@re-cinq/planning-document";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { StalePlan } from "../../../work/plans/stale-refine-asks.js";
import { mintCollabToken } from "../../../work/plans/collab-tokens.js";
import { refineAllSections } from "../../../work/plans/refine-all-sections.js";
import { planVerbsFor, type PlanVerbSeams } from "./plan-verbs-for.js";
import type { PlanVerbs } from "@re-cinq/lore-shared/project/plans/plan-engine.js";
import { pathPlans, pathRepo, repoPlan } from "./repo-plan.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { withPool } from "../with-pool.js";

const BASE = "/api/repos/{owner}/{repo}/plans";

const PlanSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  type: z.string(),
  status: z.string(),
  version: z.number(),
  createdBy: z.string(),
  updatedAt: z.string(),
});

const PlanListSchema = z.object({ plans: z.array(PlanSummarySchema) });

const repoOf = (request: Request): string =>
  `${request.params.owner}/${request.params.repo}`;

/** Lore's own plan routes beside the library's /api/plans: a repo's plan list, deleting a plan, the collab token the web tier mints for a signed-in person, and the planning line's drafting and Refine. */
export function plansRoutes(
  getPool: () => Pool | null,
  seams: PlanVerbSeams = {},
): ServerRoute[] {
  return [
    listPlansRoute(getPool),
    deletePlanRoute(getPool),
    collabTokenRoute(getPool, seams),
    draftingRoute(getPool, seams),
    refineRoute(getPool, seams),
    refineAllRoute(getPool, seams),
  ];
}

function listPlansRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: BASE,
    options: zodResponse(
      { ...bearerScope("read"), ...repoLevel("read") },
      PlanListSchema,
      {
        name: "PlanList",
      },
    ),
    handler: withPool(getPool, async (pool, request, h) =>
      h.response({ plans: await (await pathPlans(pool, request)).list() }),
    ),
  };
}

const WRITE_OPTIONS = { ...bearerScope("write"), ...repoLevel("write") };

function deletePlanRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "DELETE",
    path: `${BASE}/{id}`,
    options: zodResponse(WRITE_OPTIONS, PlanDeletedSchema, {
      name: "PlanDeleted",
      description:
        "The plan is gone for good, with its document, versions and collab tokens",
      errors: [404],
    }),
    handler: withPool(getPool, async (pool, request, h) => {
      const plans = await pathPlans(pool, request);
      const deleted = await plans.delete(String(request.params.id));

      enforceTrue(deleted, apiError(404), "plan not found");

      return h.response({ id: deleted.id });
    }),
  };
}

const PlanDeletedSchema = z.object({ id: z.string() });

// The web tier has already checked the person's session and repo access; lore-api only binds the token to this plan of this repo.
function collabTokenRoute(
  getPool: () => Pool | null,
  seams: PlanVerbSeams,
): ServerRoute {
  return {
    method: "POST",
    path: `${BASE}/{id}/collab-token`,
    options: COLLAB_TOKEN_OPTIONS,
    handler: withPool(getPool, (pool, request, h) =>
      serveCollabToken(pool, request, h, seams),
    ),
  };
}

const CollabTokenBody = z.object({
  user: z.object({ id: z.string().min(1), name: z.string().min(1) }),
  role: z.enum(["read", "write"]),
});

const CollabTokenSchema = z.object({
  token: z.string(),
  documentName: z.string(),
});

const COLLAB_TOKEN_OPTIONS = zodResponse(
  {
    ...bearerScope("write"),
    ...repoLevel("read"),
    validate: { payload: zodValidate(CollabTokenBody) },
  },
  CollabTokenSchema,
  {
    name: "PlanCollabToken",
    description:
      "A short-lived token that opens this plan's collaboration socket as one person",
    errors: [404],
  },
);

async function serveCollabToken(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
  seams: PlanVerbSeams,
) {
  const repo = repoOf(request);
  const { id: planId } = await repoPlan(pool, request);
  const body = request.payload as z.infer<typeof CollabTokenBody>;
  const token = await mintCollabToken(() => pool, {
    planId,
    repo,
    ...body,
    sessionId: sessionOf(request),
  });

  clearStaleAsksLater(seams, { id: planId, repo });

  return h.response({ token, documentName: docName({ repo, planId }) });
}

// The session row the caller signed in with; a bearer token has none.
function sessionOf(request: Request): string | undefined {
  return principalOf(request).user?.sessionId;
}

// The page opening is when a stuck ask is noticed; the token never waits on it, and a failed check is logged for the next open to retry.
function clearStaleAsksLater(seams: PlanVerbSeams, plan: StalePlan): void {
  seams.clearStaleAsks?.(plan).catch((err: unknown) => {
    console.warn(`[plans] stale Refine check of ${plan.id}: ${String(err)}`);
  });
}

// The agent's first draft of a plan this repo owns, from what its author already knows.
function draftingRoute(
  getPool: () => Pool | null,
  seams: PlanVerbSeams,
): ServerRoute {
  return {
    method: "POST",
    path: `${BASE}/{id}/drafting`,
    options: DRAFTING_OPTIONS,
    handler: withPool(getPool, async (pool, request, h) => {
      const plan = await repoPlan(pool, request);
      const verbs = await pathVerbs(request, seams);
      const body = request.payload as z.infer<typeof DraftingBody>;

      return h.response({ task_id: await verbs.draft(plan, body) }).code(202);
    }),
  };
}

const DraftingBody = z.object({
  known: z.string(),
  createdBy: z.string().min(1),
});

const DraftingSchema = z.object({ task_id: z.string() });

const DRAFTING_OPTIONS = zodResponse(
  { ...WRITE_OPTIONS, validate: { payload: zodValidate(DraftingBody) } },
  DraftingSchema,
  {
    name: "PlanDraftingStarted",
    status: 202,
    description:
      "The planning agent's first draft of the plan has been asked for",
    errors: [404],
  },
);

// One section back to the agent; while no author waits on the plan, a 409 naming why, so the editor withdraws the ask and the page says it.
function refineRoute(
  getPool: () => Pool | null,
  seams: PlanVerbSeams,
): ServerRoute {
  return {
    method: "POST",
    path: `${BASE}/{id}/refine`,
    options: REFINE_OPTIONS,
    handler: withPool(getPool, async (pool, request, h) => {
      const plan = await repoPlan(pool, request);
      const verbs = await pathVerbs(request, seams);
      const refine = request.payload as z.infer<typeof RefineBody>;

      await verbs.refine(plan, refine);

      return h.response({ slot: refine.slot }).code(202);
    }),
  };
}

const RefineBody = z.object({
  actor: z.string().min(1),
  slot: z.string().min(1),
  title: z.string(),
  baseHash: z.string().min(1),
  inputs: z.unknown(),
  uses: z.unknown(),
});

const RefineSchema = z.object({ slot: z.string() });

const REFINE_OPTIONS = zodResponse(
  { ...WRITE_OPTIONS, validate: { payload: zodValidate(RefineBody) } },
  RefineSchema,
  {
    name: "PlanRefineAsked",
    status: 202,
    description: "The planning agent has been asked to refine one section",
    errors: [404, 409],
  },
);

// Every section with settled input no Refine has written in yet, in one run; with none, a 409 that says so and starts nothing.
function refineAllRoute(
  getPool: () => Pool | null,
  seams: PlanVerbSeams,
): ServerRoute {
  return {
    method: "POST",
    path: `${BASE}/{id}/refine-all`,
    options: REFINE_ALL_OPTIONS,
    handler: withPool(getPool, async (pool, request, h) =>
      h
        .response(
          await refineAll(await repoPlan(pool, request), request, seams),
        )
        .code(202),
    ),
  };
}

async function refineAll(
  plan: Awaited<ReturnType<typeof repoPlan>>,
  request: Request,
  seams: PlanVerbSeams,
) {
  const { actor } = request.payload as z.infer<typeof RefineAllBody>;
  const sections = await settledSections(plan.id, seams);
  const verbs = await pathVerbs(request, seams);

  return {
    run_id: await verbs.refineAll(plan, { actor, sections }),
    sections: sections.map(({ slot }) => slot),
  };
}

async function settledSections(planId: string, { livePlan }: PlanVerbSeams) {
  enforceTrue(livePlan, Error, "Refine all needs the live plan");
  const { meta, blocks } = await livePlan(planId);
  const sections = refineAllSections(meta.type, blocks);

  enforceTrue(sections.length > 0, apiError(409), NOTHING_TO_REFINE);

  return sections;
}

const NOTHING_TO_REFINE =
  "nothing to refine: no answered question or resolved thread is waiting";

const RefineAllBody = z.object({ actor: z.string().min(1) });

const RefineAllSchema = z.object({
  run_id: z.string(),
  sections: z.array(z.string()),
});

const REFINE_ALL_OPTIONS = zodResponse(
  { ...WRITE_OPTIONS, validate: { payload: zodValidate(RefineAllBody) } },
  RefineAllSchema,
  {
    name: "PlanRefineAllAsked",
    status: 202,
    description:
      "The planning agent has been asked to refine, in one run, every section with an answered question or resolved thread no Refine has written in yet",
    errors: [404, 409],
  },
);

/** The verbs of the repository the path names, started in the name of the person asking. */
function pathVerbs(request: Request, seams: PlanVerbSeams): Promise<PlanVerbs> {
  return planVerbsFor(pathRepo(request), seams, callerGithubId(request));
}

// The GitHub numeric id of the signed-in person behind the request; a bearer token has none.
function callerGithubId(request: Request): number | undefined {
  return principalOf(request).user?.githubId ?? undefined;
}
