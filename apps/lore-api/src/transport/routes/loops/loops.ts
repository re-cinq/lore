// The repository's loops (specs/implementation-loop FR9, specs/issue-triage FR33, specs/protected-branch-merge): GET lists every loop with its switch state for the Loops tab's pill row, PUT flips one, DELETE …/pause resumes a paused one.
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { DB_UNAVAILABLE } from "../common-schemas.js";
import { withPool } from "../with-pool.js";
import { actingProjectFor } from "../../http/acting-project.js";
import { disarmAutoMerge } from "../repos/auto-merge-gate.js";
import { enforceRepoRow } from "./loop-switch.js";
import { codeReviewRoute } from "../code-review/code-review.js";
import { autoMergeRoute } from "../auto-merge/auto-merge.js";
import { specUpkeepRoute } from "../spec-upkeep/spec-upkeep.js";
import { dailyDigestRoute } from "../daily-digest/daily-digest.js";
import { specTicketsRoute } from "../spec-tickets/spec-tickets.js";
import { floorRunPagesWithoutCost } from "../floor/floor-runs.js";
import { PgSpecTicketsSkips } from "@re-cinq/lore-shared/project/spec-tickets-skips/spec-tickets-skips-pg.js";
import { ticketStartRoute } from "./ticket-start/ticket-start.js";
import { loopPullReads } from "./loop-pull-reads.js";
import {
  LoopKeySchema,
  LoopResumeResultSchema,
  LoopSwitchBodySchema,
  LoopSwitchResultSchema,
  RepoLoopsSchema,
} from "./loops-schema.js";

const PATH = "/api/repos/{owner}/{repo}/loops";

const SwitchParams = z.object({
  owner: z.string().min(1),
  repo: z.string().min(1),
  key: LoopKeySchema,
});

const repoOf = (p: Record<string, string>) => `${p.owner}/${p.repo}`;

/** The Loops tab's routes: the loops and their switches, and the pages of the loops that have no other home. */
export function loopsRoutes(getPool: () => Pool | null): ServerRoute[] {
  const pullReads = loopPullReads();

  return [
    readLoopsRoute(getPool),
    switchLoopRoute(getPool),
    resumeLoopRoute(getPool),
    ticketStartRoute(getPool),
    codeReviewRoute(floorRunPagesWithoutCost, pullReads),
    autoMergeRoute(getPool, floorRunPagesWithoutCost, pullReads),
    specUpkeepRoute(floorRunPagesWithoutCost, pullReads),
    dailyDigestRoute(getPool),
    specTicketsRoute(floorRunPagesWithoutCost, specTicketsSkipsOf(getPool)),
  ];
}

function specTicketsSkipsOf(getPool: () => Pool | null) {
  return (repo: string, since: string) => {
    const pool = getPool();

    enforceTrue(pool, apiError(503), DB_UNAVAILABLE);

    return new PgSpecTicketsSkips(pool).listSince(repo, since);
  };
}

function readLoopsRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: PATH,
    options: zodResponse(
      { ...bearerScope("read"), ...repoLevel("read") },
      RepoLoopsSchema,
      {
        name: "RepoLoops",
        description:
          "Every loop the repository can switch, in display order, with its name and whether it is on.",
        errors: [404],
      },
    ),
    handler: withPool(getPool, serveReadLoops),
  };
}

const SWITCH_OPTIONS = zodResponse(
  {
    ...bearerScope("admin"),
    ...repoLevel("maintain"),
    validate: {
      params: zodValidate(SwitchParams),
      payload: zodValidate(LoopSwitchBodySchema),
    },
  },
  LoopSwitchResultSchema,
  {
    name: "LoopSwitch",
    description:
      "Switch one of the repository's loops on or off. A person needs maintain on the repository. The auto-merge loop's minimum age is a repository setting (PUT /api/repos/{owner}/{repo}/settings, auto_merge.min_age_hours).",
    errors: [400, 404],
  },
);

function switchLoopRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "PUT",
    path: `${PATH}/{key}`,
    options: SWITCH_OPTIONS,
    handler: withPool(getPool, serveSwitchLoop),
  };
}

const RESUME_OPTIONS = zodResponse(
  {
    ...bearerScope("admin"),
    ...repoLevel("maintain"),
    validate: { params: zodValidate(SwitchParams) },
  },
  LoopResumeResultSchema,
  {
    name: "LoopResume",
    description:
      "Resume one of the repository's loops: forget its pause and leave its switch as it is. A loop started once per item (spec tickets, spec upkeep) first runs again the station whose model credit ran out, and answers that run's id.",
    errors: [400, 404],
  },
);

function resumeLoopRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "DELETE",
    path: `${PATH}/{key}/pause`,
    options: RESUME_OPTIONS,
    handler: withPool(getPool, serveResumeLoop),
  };
}

async function serveResumeLoop(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const { key } = request.params as z.infer<typeof SwitchParams>;
  const repo = repoOf(request.params);

  await enforceRepoRow(pool, repo);
  const { loops } = await actingProjectFor(repo, pool);
  const rerun = await loops.resume(key);

  return h.response({ ok: true as const, key, rerun_run_id: rerun }).code(200);
}

async function serveReadLoops(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const repo = repoOf(request.params);

  await enforceRepoRow(pool, repo);

  const { loops } = await actingProjectFor(repo, pool);

  return h.response({ loops: await loops.list() });
}

async function serveSwitchLoop(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const { key } = request.params as z.infer<typeof SwitchParams>;
  const { enabled } = request.payload as z.infer<typeof LoopSwitchBodySchema>;
  const repo = repoOf(request.params);

  await enforceRepoRow(pool, repo);

  const { loops } = await actingProjectFor(repo, pool);

  await loops.switch({ key, enabled });

  if (key === "merge" && !enabled) {
    await disarmAutoMerge(pool, repo);
  }

  return h.response({ ok: true as const, key, enabled }).code(200);
}
