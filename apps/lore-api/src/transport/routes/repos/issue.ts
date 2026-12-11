// Server-side because the issue read needs GitHub App credentials; the run page shows the issue it works on through here instead of sending the reader to GitHub.

import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import type { IssueRef } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { zodResponse } from "../../http/zod-response.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodValidate } from "../../http/zod-validate.js";
import { detailFlag } from "../issues/issue-detail.js";
import {
  RepoNumberParams,
  githubFailureResponse,
  onboardedProject,
} from "./github-read.js";

// A GitHub read, not a table read, so this shape is stated rather than derived.
const IssueSchema = z.object({
  number: z.number(),
  title: z.string(),
  state: z.string(),
  url: z.string().nullable(),
  body: z.string().nullable(),
  labels: z.array(z.string()).optional(),
  author: z.string().nullable().optional(),
  pullRequest: z.boolean().optional(),
});

const IssueQuery = z.object({ detail: detailFlag });

const ISSUE_OPTIONS = zodResponse(
  {
    ...bearerScope("read"),
    ...repoLevel("read"),
    validate: {
      params: zodValidate(RepoNumberParams),
      query: zodValidate(IssueQuery),
    },
  },
  IssueSchema,
  {
    name: "Issue",
    description:
      "One GitHub issue with its body; detail=true adds its labels, author and whether it is a pull request",
    errors: [400, 404],
  },
);

export function issueRoute(): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/{owner}/{repo}/issues/{number}",
    options: ISSUE_OPTIONS,
    handler: (request, h) => serveIssue(request, h),
  };
}

/** One issue as the run page shows it; GitHub's null body for an issue opened with no description stays null. */
async function serveIssue(
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const { owner, repo, number } = request.params as unknown as RepoNumberParams;
  const { detail } = request.query as z.infer<typeof IssueQuery>;

  try {
    const project = await onboardedProject(`${owner}/${repo}`);
    const issue = await project.issues.get(number);

    enforceTrue(issue !== null, apiError(404), "issue not found");

    return h.response(detail ? toDetailedWire(issue) : toWire(issue));
  } catch (err) {
    return githubFailureResponse(err, h, "issue");
  }
}

function toWire(issue: IssueRef): z.infer<typeof IssueSchema> {
  return {
    number: issue.number,
    title: issue.title,
    state: issue.state,
    url: issue.url ?? null,
    body: issue.body ?? null,
  };
}

function toDetailedWire(issue: IssueRef): z.infer<typeof IssueSchema> {
  return {
    ...toWire(issue),
    labels: issue.labels,
    author: issue.author ?? null,
    pullRequest: issue.pullRequest ?? false,
  };
}
