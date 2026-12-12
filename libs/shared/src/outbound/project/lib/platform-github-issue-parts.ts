import type { IssueFilter, IssueRef } from "./github-port.js";
import type { GitHubId } from "./platform-github-support.js";

interface OpenedByIssue {
  user?: { id: GitHubId; login?: string } | null;
  pull_request?: object | null;
}

export function filterParams(filter?: IssueFilter) {
  return {
    labels: filter?.labels?.join(","),
    creator: filter?.creator,
    since: filter?.since,
  };
}

export /** Who opened it and whether it is a pull request; each key is present only when GitHub says so, so the legacy exact-shape reads stay unchanged. */
function openedBy(issue: OpenedByIssue): Partial<IssueRef> {
  return {
    ...(issue.user ? { authorId: Number(issue.user.id) } : {}),
    ...(issue.user?.login ? { author: issue.user.login } : {}),
    ...(issue.pull_request ? { pullRequest: true } : {}),
  };
}

/** A row of lore-api's issue list as an IssueRef: the nulls `detail` answers become absent keys. */
export function issueRefOfRow({
  author,
  body,
  ...row
}: Omit<IssueRef, "author" | "body"> & {
  author?: string | null;
  body?: string | null;
}): IssueRef {
  return {
    ...row,
    ...(author ? { author } : {}),
    ...(body ? { body } : {}),
  };
}
