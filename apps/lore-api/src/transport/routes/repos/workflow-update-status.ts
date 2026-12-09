// Where one repository's workflow update stands (#4340), for the people the Update workflows button is for: the open pull request on the workflow branch and the error the workflow step last recorded, whichever of the hourly sweep or a person's request ran it.
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { getGitHubToken } from "../../../outbound/github-client.js";
import {
  WORKFLOW_PR_BRANCH,
  workflowErrorOf,
} from "../../../work/repo/workflow-update-status.js";
import { actingEnv } from "../../http/acting-env.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { withPool } from "../with-pool.js";
import { readOpenPullOnHead, type OpenPull } from "./github-person-read.js";
import { httpStatusOf } from "./github-read.js";

const StatusSchema = z.object({
  pull_request: z
    .object({ number: z.number().int(), url: z.string() })
    .nullable(),
  error: z.string().nullable(),
});

const OPTIONS = zodResponse(
  { ...bearerScope("read"), ...repoLevel("write") },
  StatusSchema,
  {
    name: "RepoWorkflowUpdateStatus",
    description:
      "Where the repository's Lore workflow update stands: the pull request open on the branch `lore/identity-token-workflow`, read on GitHub as the caller, and the error the workflow step last recorded for the repository, without its `workflow: ` prefix. Each is null when there is none; another step's error is never answered, and a GitHub read that fails answers no pull request.",
  },
);

/** GET /api/repos/{owner}/{repo}/workflow-update — repository level `write`: the status is for the people who can ask for the update. */
export function workflowUpdateStatusRoute(
  getPool: () => Pool | null,
): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/{owner}/{repo}/workflow-update",
    options: OPTIONS,
    handler: withPool(getPool, serveWorkflowUpdateStatus),
  };
}

async function serveWorkflowUpdateStatus(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const repo = `${request.params.owner}/${request.params.repo}`;
  const [pullRequest, error] = await Promise.all([
    openPullRequest(pool, request, repo),
    recordedWorkflowError(pool, repo),
  ]);

  return h.response({ pull_request: pullRequest, error });
}

/** A read GitHub refuses or fails is no pull request, never a failed answer; it is warned about, since the answer alone reads as a repository with no pull request. */
async function openPullRequest(
  pool: Pool,
  request: Request,
  repo: string,
): Promise<OpenPull | null> {
  try {
    const env = await readingEnv(pool, request, repo);

    return await readOpenPullOnHead(env, repo, WORKFLOW_PR_BRANCH);
  } catch (err) {
    console.warn(
      `[workflow-update] ${repo}: the open pull request could not be read (${failureKind(err)})`,
    );

    return null;
  }
}

/** GitHub's status, else the failure's class: never its message, which can quote a request or a response. */
function failureKind(err: unknown): string {
  const status = httpStatusOf(err);

  if (typeof status === "number") {
    return `GitHub answered ${status}`;
  }

  return err instanceof Error ? err.name : typeof err;
}

/** A person's session reads with that person's token (ADR-054). A caller that is no person reads as the App, with the installation token of the repository's owner: a read, which the App may make for anyone. */
async function readingEnv(
  pool: Pool,
  request: Request,
  repo: string,
): Promise<NodeJS.ProcessEnv> {
  const person = await actingEnv(request, pool);

  if (person) {
    return person;
  }
  const token = await getGitHubToken({ repo, installations: pool });

  enforceTrue(token, Error, "GitHub not configured");

  return { ...process.env, GITHUB_TOKEN: token };
}

async function recordedWorkflowError(
  pool: Pool,
  repo: string,
): Promise<string | null> {
  const { rows } = await pool.query<{ lastError: string | null }>(
    `SELECT last_error AS "lastError" FROM lore.repos WHERE full_name = $1`,
    [repo],
  );

  return workflowErrorOf(rows[0]?.lastError ?? null);
}
