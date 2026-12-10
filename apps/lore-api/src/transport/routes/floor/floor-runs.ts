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
import type { RepoOnboarded } from "../../http/onboarded-repo-guard.js";
import { readableReposOf, repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";

const MAX_LIMIT = 100;

const FloorRunsQuery = z
  .object({
    status: AssemblyRunStatusSchema.optional(),
    open: z
      .literal("true")
      .transform(() => true)
      .optional(),
    startItems: z
      .literal("true")
      .transform(() => true)
      .optional(),
    repo: repoFullName.optional(),
    line: z.string().min(1).optional(),
    cursor: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional(), // eslint-disable-line re-lint/max-member-chain -- pipeline over a value already in hand
  })
  .refine(({ open, status }) => open === undefined || status === undefined, {
    message: "open and status cannot be asked together",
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

export function floorRunsRoute(
  pageOf: FloorRunPageOf,
  isOnboarded: RepoOnboarded,
): ServerRoute {
  const validate = { query: zodValidate(FloorRunsQuery) };

  return {
    method: "GET",
    path: "/api/floor-runs",
    options: zodResponse({ ...READ_REPO_QUERY, validate }, FloorRunPageSchema, {
      name: "FloorRunPage",
      description:
        "One page of the external floor's runs, newest first, each with its mini pipeline; open=true lists the queued and running runs, and startItems=true adds each run's start items",
    }),
    handler: async (request: Request, h: ResponseToolkit) =>
      h.response(await servedPage(pageOf, isOnboarded, request)),
  };
}

async function servedPage(
  pageOf: FloorRunPageOf,
  isOnboarded: RepoOnboarded,
  request: Request,
): Promise<FloorRunPage> {
  const page = await pageOf(pageQueryOf(request));
  const readable = readablePage(page, readableReposOf(request));
  const reachable = principalOf(request).minted
    ? await onboardedPage(readable, isOnboarded)
    : readable;

  return asAsked(reachable, request);
}

async function onboardedPage(
  page: FloorRunPage,
  isOnboarded: RepoOnboarded,
): Promise<FloorRunPage> {
  const repos = [...new Set(page.runs.map(({ repo }) => repo))];
  const answers = await Promise.all(repos.map((repo) => isOnboarded(repo)));
  const onboarded = new Set(repos.filter((_repo, index) => answers[index]));

  return { ...page, runs: page.runs.filter(({ repo }) => onboarded.has(repo)) };
}

type FloorRunPage = z.infer<typeof FloorRunPageSchema>;

/** A row carries its start items only when the request asks: a client of an earlier release refuses a field it does not know. */
function asAsked(page: FloorRunPage, request: Request): FloorRunPage {
  if ((request.query as { startItems?: boolean }).startItems) {
    return page;
  }

  return {
    ...page,
    runs: page.runs.map(({ startItems: _unasked, ...row }) => row),
  };
}

/** A visit's gateway token that names no repository lists the runs of its own run's repository (visit-gateway-token FR-060). */
function pageQueryOf(request: Request): FloorRunPageQuery {
  const { startItems: _shape, ...query } =
    request.query as FloorRunPageQuery & {
      startItems?: boolean;
    };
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
