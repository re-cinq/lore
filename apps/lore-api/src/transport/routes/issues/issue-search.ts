import { errorMessage, type IssueRef } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { IssueFilter } from "@re-cinq/lore-shared/project/lib/github-port.js";
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import { projectFor } from "../../../outbound/project-boot.js";
import { getOnboardedReposWithCounts } from "../../../work/repo/repo-onboard.js";
import { bearerScope } from "../../http/bearer-scope.js";
import {
  readableReposOf,
  repoLevel,
  SPANS_REPOS,
} from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { withPool } from "../with-pool.js";
import { detailedRowOf, IssueListRowSchema } from "./issue-detail.js";

const MAX_ONBOARDED_REPOS = 1000;

const IssueSearchQuery = z.object({
  labels: z.string().min(1).optional(),
  creator: z.string().min(1).optional(),
  state: z.enum(["open", "closed", "all"]).default("open"),
});

type IssueSearchQuery = z.infer<typeof IssueSearchQuery>;

const IssueSearchRowSchema = IssueListRowSchema.required({
  author: true,
  body: true,
}).extend({ url: z.string().nullable() });

const IssueSearchAnswer = z.object({
  issues: z.array(IssueSearchRowSchema),
  failed: z.array(z.object({ repo: z.string(), reason: z.string() })),
});

type IssueSearchAnswer = z.infer<typeof IssueSearchAnswer>;

export type IssueLister = (
  repo: string,
  filter: IssueFilter,
) => Promise<IssueRef[]>;

const OPTIONS = zodResponse(
  {
    ...bearerScope("read"),
    ...repoLevel("read", SPANS_REPOS),
    validate: { query: zodValidate(IssueSearchQuery) },
  },
  IssueSearchAnswer,
  {
    name: "IssueSearch",
    description:
      "The issues of every onboarded repository the caller may read that carry all the labels and were opened by the creator; a repository whose read fails is named in failed and does not fail the search",
    errors: [400],
  },
);

export function issueSearchRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/issues",
    options: OPTIONS,
    handler: withPool(getPool, serveIssueSearch),
  };
}

async function serveIssueSearch(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const query = request.query as unknown as IssueSearchQuery;

  enforceTrue(
    query.labels || query.creator,
    apiError(400),
    "labels or creator is required",
  );

  return h.response(
    await searchOnboardedIssues(
      pool,
      readableReposOf(request),
      issueFilterOf(query),
      async (repo, filter) => (await projectFor(repo)).issues.list(filter),
    ),
  );
}

function issueFilterOf({
  labels,
  creator,
  state,
}: IssueSearchQuery): IssueFilter {
  return {
    state,
    ...(labels ? { labels: labels.split(",").filter(Boolean) } : {}),
    ...(creator ? { creator } : {}),
  };
}

/** Every onboarded repository the caller may read is read at once; one whose read throws is named in `failed`, so a single outage never hides the others' issues. */
export async function searchOnboardedIssues(
  pool: Pool,
  readable: string[] | null,
  filter: IssueFilter,
  listIssues: IssueLister,
): Promise<IssueSearchAnswer> {
  const { repos } = await getOnboardedReposWithCounts(
    pool,
    MAX_ONBOARDED_REPOS,
    0,
    readable,
  );
  const reads = await Promise.all(
    repos.map(({ fullName }) => readRepo(fullName, filter, listIssues)),
  );

  return {
    issues: reads.flatMap((read) => read.issues),
    failed: reads.flatMap((read) => read.failed),
  };
}

async function readRepo(
  repo: string,
  filter: IssueFilter,
  listIssues: IssueLister,
): Promise<IssueSearchAnswer> {
  try {
    const issues = await listIssues(repo, filter);

    return { issues: issues.map(searchRowOf), failed: [] };
  } catch (err) {
    return { issues: [], failed: [{ repo, reason: errorMessage(err) }] };
  }
}

function searchRowOf(issue: IssueRef): IssueSearchAnswer["issues"][number] {
  return { ...detailedRowOf(issue), url: issue.url ?? null };
}
