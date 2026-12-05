// The onboarded repositories by name (specs/lore-sdk FR-013): what a caller needs to pick one, without the settings and counts `GET /api/repos` carries for Lore's own pages.

import { errorMessage } from "@re-cinq/lore-shared";
import { toRow } from "@re-cinq/lore-shared/lib/row.js";
import { wireSchema } from "@re-cinq/lore-shared/lib/wire-schema.js";
import { RepoSchema, REPO_COLUMNS } from "@re-cinq/lore-shared/models/repo.js";
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import { getOnboardedReposWithCounts } from "../../../work/repo/repo-onboard.js";
import { bearerScope } from "../../http/bearer-scope.js";
import {
  readableReposOf,
  repoLevel,
  SPANS_REPOS,
} from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { clampedLimit, offsetParam } from "../common-schemas.js";
import { withPool } from "../with-pool.js";

const NAMED = {
  fullName: true,
  owner: true,
  name: true,
  team: true,
  onboardedAt: true,
  lastIngestedAt: true,
  onboardingPrMerged: true,
} as const;

const NAMED_COLUMNS = {
  fullName: REPO_COLUMNS.fullName,
  owner: REPO_COLUMNS.owner,
  name: REPO_COLUMNS.name,
  team: REPO_COLUMNS.team,
  onboardedAt: REPO_COLUMNS.onboardedAt,
  lastIngestedAt: REPO_COLUMNS.lastIngestedAt,
  onboardingPrMerged: REPO_COLUMNS.onboardingPrMerged,
} as const;

const OnboardedQuery = z.object({
  limit: clampedLimit.default(100),
  offset: offsetParam,
});

type OnboardedQuery = z.infer<typeof OnboardedQuery>;

const OnboardedRepos = z.object({
  repos: z.array(wireSchema(RepoSchema.pick(NAMED), NAMED_COLUMNS)),
  total: z.number(),
  limit: z.number(),
  offset: z.number(),
});

const OPTIONS = zodResponse(
  {
    ...bearerScope("read"),
    ...repoLevel("read", SPANS_REPOS),
    validate: { query: zodValidate(OnboardedQuery) },
  },
  OnboardedRepos,
  {
    name: "OnboardedRepos",
    description:
      "A page of the onboarded repositories the caller may read, by name, with the total",
    errors: [400],
  },
);

export function onboardedReposRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/onboarded",
    options: OPTIONS,
    handler: withPool(getPool, serveOnboarded),
  };
}

async function serveOnboarded(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const { limit, offset } = request.query as unknown as OnboardedQuery;

  try {
    return h.response(
      await onboardedPage(pool, { limit, offset }, readableReposOf(request)),
    );
  } catch (err) {
    return h.response({ error: errorMessage(err) }).code(500);
  }
}

async function onboardedPage(
  pool: Pool,
  { limit, offset }: OnboardedQuery,
  readable: string[] | null,
) {
  const { repos, total } = await getOnboardedReposWithCounts(
    pool,
    limit,
    offset,
    readable,
  );

  return { repos: repos.map(namedRepo), total, limit, offset };
}

type NamedRepo = z.infer<ReturnType<typeof RepoSchema.pick<typeof NAMED>>>;

function namedRepo(repo: NamedRepo) {
  const named: NamedRepo = {
    fullName: repo.fullName,
    owner: repo.owner,
    name: repo.name,
    team: repo.team,
    onboardedAt: repo.onboardedAt,
    lastIngestedAt: repo.lastIngestedAt,
    onboardingPrMerged: repo.onboardingPrMerged,
  };

  return toRow(NAMED_COLUMNS, named);
}
