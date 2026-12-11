// A repository's own lines (specs/repo-packs FR-RP-20): the Lines tab lists the lines its last sync listed, and a person with write starts one for that repository.
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import { floorConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { PgRepoPackSyncs } from "@re-cinq/lore-shared/project/repo-pack-syncs/repo-pack-syncs-pg.js";
import {
  configuredFloorLines,
  floorOwnVersions,
  listRepoLines,
  startRepoLine,
  type RepoLinesDeps,
} from "../../../work/pack/repo-lines.js";
import { projectFor, runsOf } from "../../../outbound/project-boot.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { withPool } from "../with-pool.js";

const RepoLinesSchema = z.object({
  lines: z.array(z.object({ name: z.string(), floor_id: z.string() })),
});

const StartedRepoLineSchema = z.object({ run_id: z.string() });

const LIST_OPTIONS = zodResponse(
  { ...bearerScope("read"), ...repoLevel("read") },
  RepoLinesSchema,
  {
    name: "RepoLines",
    description:
      "The repository's own lines (its .lore/lines folders) as its last sync listed them, each with its short name and its floor id: the line's own id for the repository's version of a line Lore or the organisation pack supplies, `<owner>-<repo>-<line>` for a new line. A line the floor would not archive for its open runs stays listed; a line whose file is refused is listed only while an earlier sync listed it. Empty before the repository's first sync.",
  },
);

const START_OPTIONS = zodResponse(
  { ...bearerScope("task"), ...repoLevel("write") },
  StartedRepoLineSchema,
  {
    name: "RepoLineStarted",
    status: 201,
    description:
      "Start one of the repository's own lines for that repository, with no issue, as the person who asked. A line that declares a git arg `repo` also starts with the repository at its default branch. The run is recorded like any run Lore starts. The repository's version of a line Lore or the organisation pack supplies starts under that line's id, and the floor runs the repository's version. 404 for a line the repository's last sync does not list.",
    errors: [404],
  },
);

const productionDeps = (pool: Pool): RepoLinesDeps => ({
  syncs: new PgRepoPackSyncs(pool),
  runsOf,
  ownVersions: floorOwnVersions,
  floorLines: configuredFloorLines,
  defaultBranch: async (repo) => (await projectFor(repo)).repo.defaultBranch(),
});

const repoOf = (request: Request): string =>
  `${request.params.owner}/${request.params.repo}`;

/** The two routes of a repository's Lines tab. */
export function repoLinesRoutes(
  getPool: () => Pool | null,
  depsOf: (pool: Pool) => RepoLinesDeps = productionDeps,
): ServerRoute[] {
  return [listRoute(getPool, depsOf), startRoute(getPool, depsOf)];
}

function listRoute(
  getPool: () => Pool | null,
  depsOf: (pool: Pool) => RepoLinesDeps,
): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/{owner}/{repo}/lines",
    options: LIST_OPTIONS,
    handler: withPool(getPool, async (pool, request, h) =>
      h.response({
        lines: await listRepoLines(depsOf(pool), repoOf(request)),
      }),
    ),
  };
}

function startRoute(
  getPool: () => Pool | null,
  depsOf: (pool: Pool) => RepoLinesDeps,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/lines/{line}/start",
    options: START_OPTIONS,
    handler: withPool(getPool, (pool, request, h) =>
      serveStart(depsOf(pool), request, h),
    ),
  };
}

async function serveStart(
  deps: RepoLinesDeps,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  enforceTrue(floorConfigured(), apiError(503), "no_floor");
  const runId = await startRepoLine(
    deps,
    repoOf(request),
    request.params.line,
    principalOf(request).user?.githubId,
  );

  return h.response({ run_id: runId }).code(201);
}
