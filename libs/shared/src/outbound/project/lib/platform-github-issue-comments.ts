import type { Octokit } from "octokit";
import type { IssueCommentWithAuthor } from "./github-port.js";
import { split, type GitHubId } from "./platform-github-support.js";

const PAGE_SIZE = 100;

interface RawComment {
  id: GitHubId;
  user?: { login: string; id: GitHubId } | null;
  body?: string | null;
  created_at: string;
  updated_at: string;
}

/** Every comment of the issue, oldest first, the bot's and Lore's own chatter included. */
export async function listEveryIssueComment(
  ok: Octokit,
  repo: string,
  number: number,
): Promise<IssueCommentWithAuthor[]> {
  const everyComment: IssueCommentWithAuthor[] = [];

  for (let page = 1; ; page++) {
    const rows = await commentPage(ok, repo, number, page);

    everyComment.push(...rows.map(toCommentWithAuthor));

    if (rows.length < PAGE_SIZE) {
      return everyComment;
    }
  }
}

async function commentPage(
  ok: Octokit,
  repo: string,
  number: number,
  page: number,
): Promise<RawComment[]> {
  const [owner, name] = split(repo);
  const { issues } = ok.rest;
  const { data: rows } = await issues.listComments({
    owner,
    repo: name,
    issue_number: number,
    per_page: PAGE_SIZE,
    page,
  });

  return rows;
}

function toCommentWithAuthor(raw: RawComment): IssueCommentWithAuthor {
  return {
    id: Number(raw.id),
    author: { login: raw.user?.login ?? "", id: Number(raw.user?.id ?? 0) },
    body: raw.body ?? "",
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}
