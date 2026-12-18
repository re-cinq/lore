// One issue comment read strictly: whose it is, which issue it is on, when it was written and whether anyone edited it since. GitHub's REST comment carries no edit mark, so that is read over GraphQL.
import type { Octokit } from "octokit";
import type { IssueCommentFacts } from "./github-port.js";
import { split, type GitHubId } from "./platform-github-support.js";

/** The fields of GitHub's REST issue comment this read uses. */
// eslint-disable-next-line re-lint/no-row-types-outside-models -- GitHub's REST issue comment, not a table of Lore's
interface CommentFieldsRead {
  node_id: string;
  html_url: string;
  issue_url: string;
  created_at: string;
  user?: { id: GitHubId; login: string; type?: string } | null;
}

const LAST_EDITED = `query($id: ID!) { node(id: $id) { ... on IssueComment { lastEditedAt } } }`;

/** GitHub's answers that mean there is no such comment. */
const COMMENT_MISSING = new Set([404, 410]);

/** The comment, or null only when GitHub answers 404 or 410; any other failure, of either read, throws, so a caller never takes an outage for a missing comment or an unedited one. */
export async function getIssueCommentStrict(
  ok: Octokit,
  repo: string,
  commentId: number,
): Promise<IssueCommentFacts | null> {
  const fields = await restComment(ok, repo, commentId).catch(missingOrThrow);

  return fields
    ? factsOf(fields, await lastEditedAt(ok, fields.node_id))
    : null;
}

async function restComment(
  ok: Octokit,
  repo: string,
  commentId: number,
): Promise<CommentFieldsRead> {
  const [owner, name] = split(repo);
  const { issues } = ok.rest;
  const { data: comment } = await issues.getComment({
    owner,
    repo: name,
    comment_id: commentId,
  });

  return comment as CommentFieldsRead;
}

async function lastEditedAt(ok: Octokit, nodeId: string): Promise<unknown> {
  const answer: { node?: { lastEditedAt?: unknown } | null } = await ok.graphql(
    LAST_EDITED,
    { id: nodeId },
  );

  return answer.node?.lastEditedAt ?? null;
}

function factsOf(raw: CommentFieldsRead, editedAt: unknown): IssueCommentFacts {
  return {
    issue: Number(/\/(\d+)$/.exec(raw.issue_url)?.[1]),
    authorId: raw.user ? Number(raw.user.id) : null,
    authorLogin: raw.user?.login ?? null,
    authorIsBot: raw.user?.type === "Bot",
    createdAt: raw.created_at,
    edited: editedAt !== null,
    url: raw.html_url,
  };
}

function missingOrThrow(error: unknown): null {
  if (COMMENT_MISSING.has((error as { status?: number }).status ?? 0)) {
    return null;
  }
  throw error;
}
