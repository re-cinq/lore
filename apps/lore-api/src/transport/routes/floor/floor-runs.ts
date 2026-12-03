// GET /api/floor-runs — one page of the external floor's runs, newest first, each with its mini pipeline: what the live run list reads, and reads again when the floor says a run started.
import type { Request, ResponseToolkit, ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import { floorConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
import type { LoopRunsRead } from "@re-cinq/lore-shared/loops/loop-sections.js";
import { AssemblyRunStatusSchema } from "@re-cinq/lore-shared/models/assembly-run.js";
import { floorRunRows } from "../../../work/floor/floor-backed-runs.js";
import type { FloorRunPageQuery } from "../../../work/floor/floor-run-reader.js";
import {
  FloorRunPageSchema,
  type FloorRunRow,
} from "../../../work/floor/floor-run-rows.js";
import { repoFullName } from "../common-schemas.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { readableReposOf, repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";

const MAX_LIMIT = 100;

const FloorRunsQuery = z.object({
  status: AssemblyRunStatusSchema.optional(),
  repo: repoFullName.optional(),
  line: z.string().min(1).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional(), // eslint-disable-line re-lint/max-member-chain -- pipeline over a value already in hand
});

export type FloorRunPageOf = (
  query: FloorRunPageQuery,
) => Promise<z.infer<typeof FloorRunPageSchema>>;

/** The floor's pages where a floor is configured; an empty page where none is. */
export const floorRunPages: FloorRunPageOf = async (query) =>
  floorConfigured()
    ? floorRunRows().page(query)
    : { runs: [], next_cursor: null };

/** The same pages without the cost of each run, for the Loops tab, which shows none and paid the floor's slow cost summary on every load. */
export const floorRunPagesWithoutCost: FloorRunPageOf = async (query) =>
  floorConfigured()
    ? floorRunRows().pageWithoutCost(query)
    : { runs: [], next_cursor: null };

/** The newest runs of one line on the repository, as a loop's sections read them. */
export function loopRunsOf(
  pageOf: FloorRunPageOf,
  repo: string,
): LoopRunsRead<FloorRunRow> {
  return async (query) => (await pageOf({ repo, ...query })).runs;
}

const READ_REPO_QUERY = {
  ...bearerScope("read"),
  ...repoLevel("read", {
    from: "query",
    name: "repo",
    visitOwnWhenAbsent: true,
  }),
};

export function floorRunsRoute(pageOf: FloorRunPageOf): ServerRoute {
  const validate = { query: zodValidate(FloorRunsQuery) };

  return {
    method: "GET",
    path: "/api/floor-runs",
    options: zodResponse({ ...READ_REPO_QUERY, validate }, FloorRunPageSchema, {
      name: "FloorRunPage",
      description:
        "One page of the external floor's runs, newest first, each with its mini pipeline",
    }),
    handler: async (request: Request, h: ResponseToolkit) =>
      h.response(
        readablePage(
          await pageOf(pageQueryOf(request)),
          readableReposOf(request),
        ),
      ),
  };
}

/** A visit's gateway token that names no repository lists the runs of its own run's repository (visit-gateway-token FR-060). */
function pageQueryOf(request: Request): FloorRunPageQuery {
  const query = request.query as FloorRunPageQuery;
  const own = principalOf(request).gateway?.repo;

  return own && !query.repo ? { ...query, repo: own } : query;
}

/** A person reads only runs of repositories on their sign-in list (SC-018); a service token (null) reads every run. */
function readablePage(
  page: z.infer<typeof FloorRunPageSchema>,
  readable: string[] | null,
): z.infer<typeof FloorRunPageSchema> {
  if (readable === null) {
    return page;
  }
  const allowed = new Set(readable.map((repo) => repo.toLowerCase()));

  return {
    ...page,
    runs: page.runs.filter((run) => allowed.has(run.repo.toLowerCase())),
  };
}
