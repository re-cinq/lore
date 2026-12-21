import { enforceTrue } from "../../../lib/enforce.js";
import type { Octokit } from "octokit";
import type { PullRef } from "../pulls/pull-requests-port.js";

/** An id as octokit reads it: a bigint only above 2^53, which no GitHub id has reached. */
export type GitHubId = number | bigint;

/** Splits an `owner/repo` slug into its two path segments for octokit calls. */
export function split(repo: string): [string, string] {
  const [owner, name] = repo.split("/");

  return [owner, name];
}

/** The octokit pull-request payload fields `toPullRef` reads. */
interface OctokitPull {
  number: number;
  title: string;
  head: { ref: string; sha?: string; repo?: { full_name?: string } | null };
  base?: { ref: string };
  node_id?: string;
  state: string;
  merged_at?: string | null;
  merge_commit_sha?: string | null;
  closed_at?: string | null;
  created_at?: string;
  html_url: string;
  labels?: Array<{ name: string }>;
  user?: { login?: string; id?: GitHubId } | null;
  draft?: boolean;
  mergeable?: boolean | null;
  body?: string | null;
  auto_merge?: unknown;
}

export function toPullRef(repo: string, pr: OctokitPull): PullRef {
  return {
    repo,
    number: pr.number,
    title: pr.title,
    branch: pr.head.ref,
    state: pr.merged_at ? "merged" : (pr.state as "open" | "closed"),
    labels: (pr.labels ?? []).map((l) => l.name),
    url: pr.html_url,
    author: pr.user?.login ?? "",
    draft: pr.draft ?? false,
    headSha: pr.head.sha,
    // Only `pulls.get` returns this; a list read leaves it undefined, which is not the same as null (GitHub still computing).
    mergeable: pr.mergeable,
    autoMerge: Boolean(pr.auto_merge),
    ...optionalFieldsOf(pr),
  };
}

function optionalFieldsOf(
  pr: OctokitPull,
): Partial<Pick<PullRef, OptionalPullField | "authorId">> {
  const headRepo = pr.head.repo;

  return {
    ...whenPresent("nodeId", pr.node_id),
    ...whenPresent("baseBranch", pr.base?.ref),
    ...whenPresent("mergedAt", pr.merged_at),
    // On an unmerged pull request this is GitHub's test merge, which is on no branch.
    ...whenPresent("mergeSha", pr.merged_at ? pr.merge_commit_sha : null),
    ...whenPresent("closedAt", pr.closed_at),
    ...whenPresent("createdAt", pr.created_at),
    ...whenPresent("headRepo", headRepo?.full_name),
    ...whenPresent("body", pr.body),
    ...(pr.user?.id ? { authorId: Number(pr.user.id) } : {}),
  };
}

type OptionalPullField =
  | "mergedAt"
  | "mergeSha"
  | "closedAt"
  | "createdAt"
  | "headRepo"
  | "body"
  | "nodeId"
  | "baseBranch";

/** GitHub answers an absent value as null; the ref carries the field only when there is one. */
function whenPresent(
  key: OptionalPullField,
  value: string | null | undefined,
): Partial<Pick<PullRef, OptionalPullField>> {
  return value ? { [key]: value } : {};
}

/** Repo default branch, shared by listTree and getDefaultBranch. */
export async function defaultBranch(
  ok: Octokit,
  repo: string,
): Promise<string> {
  const [owner, name] = split(repo);
  const { repos } = ok.rest;
  const { data: repository } = await repos.get({ owner, repo: name });

  const branch: unknown = repository.default_branch;

  enforceTrue(
    !(typeof branch !== "string" || branch === ""),
    Error,
    `GitHub names no default branch for ${repo}`,
  );

  return branch;
}
