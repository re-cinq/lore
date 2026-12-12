import type { Octokit } from "octokit";
import type {
  PullReview,
  ReviewComment,
  IssueComment,
  ReviewThread,
  CiConclusion,
  CheckRun,
} from "../pulls/pull-requests-port.js";
import { ciConclusionOf } from "../pulls/check-runs.js";
import { split, type GitHubId } from "./platform-github-support.js";

/** PR review/comment/CI reads for PlatformGitHub — everything downstream of a PR's review state. */

export async function listReviews(
  ok: Octokit,
  repo: string,
  number: number,
): Promise<PullReview[]> {
  const [owner, name] = split(repo);
  const { pulls } = ok.rest;
  const reviews = await ok.paginate(pulls.listReviews, {
    owner,
    repo: name,
    pull_number: number,
  });

  return reviews.map((r) => ({
    id: Number(r.id),
    state: r.state,
    body: r.body,
    user: r.user?.login ?? "unknown",
    submitted_at: r.submitted_at ?? "",
  }));
}

export async function listComments(
  ok: Octokit,
  repo: string,
  number: number,
): Promise<ReviewComment[]> {
  const [owner, name] = split(repo);
  const { pulls } = ok.rest;
  const comments = await ok.paginate(pulls.listReviewComments, {
    owner,
    repo: name,
    pull_number: number,
  });

  return comments.map(toReviewComment);
}

/** `user` is optional here because GitHub returns null for comments from deleted accounts, which octokit's types do not admit. */
interface GitHubReviewComment {
  id: GitHubId;
  path: string;
  line?: number | null;
  original_line?: number | null;
  body: string;
  user?: { login?: string } | null;
  created_at: string;
  pull_request_review_id?: GitHubId | null;
  in_reply_to_id?: GitHubId | null;
}

export function toReviewComment(c: GitHubReviewComment): ReviewComment {
  return {
    id: Number(c.id),
    path: c.path,
    line: lineOf(c),
    body: c.body,
    user: c.user?.login ?? "unknown",
    created_at: c.created_at,
    review_id: optionalIdOf(c.pull_request_review_id),
    in_reply_to_id: optionalIdOf(c.in_reply_to_id),
  };
}

function optionalIdOf(id: GitHubId | null | undefined): number | null {
  return id == null ? null : Number(id);
}

function lineOf(c: GitHubReviewComment): number | null {
  return c.line ?? c.original_line ?? null;
}

/** The reviewThreads GraphQL response — only the fields the mapper reads. */
interface ReviewThreadsResponse {
  repository?: {
    pullRequest?: {
      reviewThreads: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: Array<{
          id: string;
          isResolved: boolean;
          isOutdated: boolean;
          path: string | null;
          comments: {
            pageInfo?: { hasNextPage: boolean };
            nodes: Array<{
              databaseId: number | null;
              author: { login: string } | null;
              originalCommit: { oid: string } | null;
            }>;
          };
        }>;
      };
    };
  };
}

/** Review threads with their comment ids. GraphQL rather than REST because resolution state (`isResolved`, `isOutdated`) is a thread-level fact the REST review-comments endpoint does not report at all. */
const REVIEW_THREADS_QUERY = `query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
        repository(owner: $owner, name: $name) {
          pullRequest(number: $number) {
            reviewThreads(first: 100, after: $cursor) {
              pageInfo { hasNextPage endCursor }
              nodes {
                id
                isResolved
                isOutdated
                path
                comments(first: 100) {
                  pageInfo { hasNextPage }
                  nodes { databaseId author { login } originalCommit { oid } }
                }
              }
            }
          }
        }
      }`;

export async function listReviewThreads(
  ok: Octokit,
  repo: string,
  number: number,
): Promise<ReviewThread[]> {
  const threads: ReviewThread[] = [];
  let cursor: string | null = null;
  let hasNextPage = true;

  while (hasNextPage) {
    const page = await reviewThreadsPage(ok, repo, number, cursor);

    if (!page) {
      break;
    }

    pushThreadPage(threads, repo, number, page);
    hasNextPage = page.pageInfo.hasNextPage;
    cursor = page.pageInfo.endCursor;
  }

  return threads;
}

/** One page of review threads, or undefined when the PR is gone from the response. */
async function reviewThreadsPage(
  ok: Octokit,
  repo: string,
  number: number,
  cursor: string | null,
) {
  const [owner, name] = split(repo);
  const response: ReviewThreadsResponse = await ok.graphql(
    REVIEW_THREADS_QUERY,
    { owner, name, number, cursor },
  );

  const { repository } = response;

  return repository?.pullRequest?.reviewThreads;
}

function pushThreadPage(
  threads: ReviewThread[],
  repo: string,
  number: number,
  page: NonNullable<
    NonNullable<ReviewThreadsResponse["repository"]>["pullRequest"]
  >["reviewThreads"],
): void {
  page.nodes.forEach((node) => {
    warnIfThreadTruncated(node, repo, number);
    threads.push(threadOf(node));
  });
}

type ThreadNode = NonNullable<
  NonNullable<ReviewThreadsResponse["repository"]>["pullRequest"]
>["reviewThreads"]["nodes"][number];

function threadOf({ comments, ...thread }: ThreadNode): ReviewThread {
  return {
    ...thread,
    comments: comments.nodes.map((c) => ({
      databaseId: c.databaseId,
      author: c.author?.login ?? null,
      commitSha: c.originalCommit?.oid ?? null,
    })),
  };
}

/** 100+-comment threads are out of scope; warn so a failed databaseId join reads as "past the cap", not "no thread". */
function warnIfThreadTruncated(
  node: { id: string; comments: { pageInfo?: { hasNextPage: boolean } } },
  repo: string,
  number: number,
): void {
  const { comments } = node;

  if (comments.pageInfo?.hasNextPage) {
    console.warn(
      `[github] review thread ${node.id} on ${repo}#${number} has >100 comments — late comments will not join by databaseId`,
    );
  }
}

export async function listIssueComments(
  ok: Octokit,
  repo: string,
  number: number,
): Promise<IssueComment[]> {
  const [owner, name] = split(repo);
  const { issues } = ok.rest;
  const comments = await ok.paginate(issues.listComments, {
    owner,
    repo: name,
    issue_number: number,
  });

  return comments.filter(isHumanComment).map(toIssueComment);
}

/** Lore's own status chatter is not review feedback, so it never reaches the thread a reader sees. */
function isHumanComment(c: { body?: string }): boolean {
  return (
    !c.body?.startsWith("PR created:") &&
    !c.body?.startsWith("Agent ") &&
    !c.body?.startsWith("Task ")
  );
}

function toIssueComment(c: {
  id: GitHubId;
  body?: string;
  user?: { login?: string } | null;
  created_at: string;
}): IssueComment {
  return {
    id: Number(c.id),
    body: c.body ?? "",
    user: c.user?.login ?? "unknown",
    created_at: c.created_at,
  };
}

/** All check runs for a ref, paginated once, plus its commit statuses read as runs — source for both ciConclusion and the raw listChecks the auto-merge gate reads. */
export async function checkRuns(
  ok: Octokit,
  repo: string,
  ref: string,
): Promise<CheckRun[]> {
  const [owner, name] = split(repo);
  const { checks } = ok.rest;
  const runs = await ok.paginate(checks.listForRef, {
    owner,
    repo: name,
    ref,
    per_page: 100,
  });

  return [
    ...runs.map(checkRunOf),
    ...(await commitStatusRuns(ok, owner, name, ref)),
  ];
}

/** The commit statuses of a ref as the check runs they stand for: CI that reports through statuses (an OAuth or PAT service connection) publishes no check runs at all, so without this such a ref reads as having no CI. */
async function commitStatusRuns(
  ok: Octokit,
  owner: string,
  repo: string,
  ref: string,
): Promise<CheckRun[]> {
  const { repos } = ok.rest;
  const combined = await repos
    .getCombinedStatusForRef({ owner, repo, ref, per_page: 100 })
    .catch(withoutStatusPermission);

  return (combined?.data.statuses ?? []).map(statusAsRun);
}

/** An installation without the commit-statuses permission answers 403; its check runs still decide, rather than every CI read failing. */
function withoutStatusPermission(err: unknown): undefined {
  if ((err as { status?: number }).status !== 403) {
    throw err;
  }

  console.warn(
    "[github] commit statuses unreadable (403): the GitHub App lacks the statuses permission",
  );

  return undefined;
}

const STATUS_CONCLUSION: Record<string, string | null> = {
  success: "success",
  pending: null,
};

function statusAsRun(s: { context: string; state: string }): CheckRun {
  return {
    name: s.context,
    status: s.state === "pending" ? "in_progress" : "completed",
    conclusion:
      s.state in STATUS_CONCLUSION ? STATUS_CONCLUSION[s.state] : "failure",
    output: { title: null, summary: null },
  };
}

/** The fields of a listed check run that Lore reads. */
interface ListedCheckRun {
  id: GitHubId;
  app: { slug?: string } | null;
  name: string;
  status: string;
  conclusion: string | null;
  output: { title: string | null; summary: string | null };
}

/** One check run as Lore reads it. Projected, not spread: the output also carries `text` and the annotation counters, none of which a prompt has room for. */
function checkRunOf(r: ListedCheckRun): CheckRun {
  return {
    id: Number(r.id),
    app: r.app?.slug,
    name: r.name,
    status: r.status,
    conclusion: r.conclusion,
    output: { title: r.output.title, summary: r.output.summary },
  };
}

export async function ciConclusion(
  ok: Octokit,
  repo: string,
  ref: string,
): Promise<CiConclusion> {
  return ciConclusionOf(await checkRuns(ok, repo, ref));
}
