import type { Octokit } from "octokit";
import type {
  IssueRef,
  IssueFilter,
  IssueState,
  CloseReason,
  PostedComment,
} from "./github-port.js";
import { split, type GitHubId } from "./platform-github-support.js";
import { filterParams, openedBy } from "./platform-github-issue-parts.js";
import type { IssuesApi } from "./platform-github-api.js";

/** GitHub Issues read/write paths for PlatformGitHub — the non-PR half of GitHubPort. */

type OctokitLabel = string | { name?: string | null };

interface OctokitIssue {
  number: number;
  title: string;
  state: string;
  labels: OctokitLabel[];
  html_url: string;
  body?: string | null;
  assignees?: Array<{ login: string }> | null;
  closed_at?: string | null;
  user?: { id: GitHubId; login?: string } | null;
  pull_request?: object | null;
  issue_dependencies_summary?: {
    total_blocked_by: number;
    blocking: number;
  } | null;
}

export async function listIssues(
  ok: Octokit,
  repo: string,
  filter?: IssueFilter,
): Promise<IssueRef[]> {
  const [owner, name] = split(repo);
  const { issues } = ok.rest;
  const rows = await ok.paginate(issues.listForRepo, {
    owner,
    repo: name,
    state: filter?.state ?? "open",
    ...filterParams(filter),
    per_page: 100,
  });

  return rows
    .filter((i) => !i.pull_request)
    .filter((i) => closedWithin(i, filter))
    .map((i) => toListedIssueRef(repo, i));
}

/** GitHub's `since` is an updated-at cutoff; for a closed listing the digest wants issues CLOSED in the window, so a reopened-and-relabelled old closure is dropped here. */
function closedWithin(issue: OctokitIssue, filter?: IssueFilter): boolean {
  if (filter?.state !== "closed" || !filter.since) {
    return true;
  }

  return (issue.closed_at ?? "") >= filter.since;
}

/** The listing projection: the shared IssueRef fields plus the creation time and the count of open issues this one blocks, which only the list read carries. */
function toListedIssueRef(
  repo: string,
  issue: OctokitIssue & { created_at: string },
): IssueRef {
  const unblocksCount = issue.issue_dependencies_summary?.blocking;

  return {
    ...toIssueRef(repo, issue),
    createdAt: issue.created_at,
    ...(unblocksCount ? { unblocksCount } : {}),
  };
}

/** The IssueRef fields every issue read projects, blocked-by count included: a promoted dependency read one at a time once lost its links and floor #376 started while #374 and #375 were open (2026-12-11). GitHub answers an empty body as null, which projects as no body at all. */
function toIssueRef(repo: string, issue: OctokitIssue): IssueRef {
  const blockedByCount = issue.issue_dependencies_summary?.total_blocked_by;

  return {
    repo,
    number: issue.number,
    title: issue.title,
    state: issue.state as IssueState,
    labels: labelNames(issue.labels),
    url: issue.html_url,
    ...openedBy(issue),
    ...(issue.body ? { body: issue.body } : {}),
    ...assigneesOf(issue),
    ...(issue.closed_at ? { closedAt: issue.closed_at } : {}),
    ...(blockedByCount ? { blockedByCount } : {}),
  };
}

/** Present only when somebody is assigned, so the legacy exact-shape reads stay unchanged. */
function assigneesOf(issue: OctokitIssue): { assignees?: string[] } {
  const logins = (issue.assignees ?? []).map((a) => a.login);

  return logins.length > 0 ? { assignees: logins } : {};
}

/** Label names out of octokit's string-or-object label array, blanks dropped. */
function labelNames(labels: OctokitLabel[]): string[] {
  return labels
    .map((l) => (typeof l === "string" ? l : (l.name ?? "")))
    .filter(Boolean);
}

/** The issue or pull request, or null for any failure at all: a missing issue, an outage and a refused App read alike. `getIssueStrict` tells them apart. */
export async function getIssue(
  ok: Octokit,
  repo: string,
  number: number,
): Promise<IssueRef | null> {
  return readIssue(ok, repo, number).catch(() => null);
}

/** The issue or pull request; every failure GitHub or the network answers is thrown. */
export async function readIssue(
  ok: Octokit,
  repo: string,
  number: number,
): Promise<IssueRef> {
  return toIssueRef(repo, await issueData(ok, repo, number));
}

export async function getIssueLabels(
  ok: Octokit,
  repo: string,
  number: number,
): Promise<string[]> {
  return labelNames((await issueData(ok, repo, number)).labels);
}

async function issueData(ok: Octokit, repo: string, number: number) {
  const [owner, name] = split(repo);
  const { issues } = ok.rest;
  const { data: issue } = await issues.get({
    owner,
    repo: name,
    issue_number: number,
  });

  return issue;
}

/** Filters by state here rather than trusting the summary's count, whose closed-blocker semantics GitHub does not document. */
export async function listOpenBlockers(
  ok: Octokit,
  repo: string,
  number: number,
): Promise<number[]> {
  const [owner, name] = split(repo);
  const { issues } = ok.rest;
  const blockers = await ok.paginate(issues.listDependenciesBlockedBy, {
    owner,
    repo: name,
    issue_number: number,
    per_page: 100,
  });

  return blockers.filter((b) => b.state === "open").map((b) => b.number);
}

interface IssueDraft {
  title: string;
  body: string;
  labels?: string[];
}

export async function createIssue(
  ok: Octokit,
  repo: string,
  draft: IssueDraft,
): Promise<IssueRef> {
  const labels = draft.labels ?? ["lore-managed"];
  const created = await createIssueRow(ok.rest.issues, repo, {
    ...draft,
    labels,
  });

  return {
    repo,
    number: created.number,
    title: draft.title,
    state: "open",
    labels,
    url: created.html_url,
  };
}

/** The raw create call; the caller projects the IssueRef so the labels it asked for are the ones it reports. */
async function createIssueRow(
  issues: IssuesApi,
  repo: string,
  { title, body, labels }: { title: string; body: string; labels: string[] },
): Promise<{ number: number; html_url: string }> {
  const [owner, name] = split(repo);
  const { data: created } = await issues.create({
    owner,
    repo: name,
    title,
    body,
    labels,
  });

  return created;
}

export async function listLabels(ok: Octokit, repo: string): Promise<string[]> {
  const [owner, name] = split(repo);
  const { issues } = ok.rest;
  const labels = await ok.paginate(issues.listLabelsForRepo, {
    owner,
    repo: name,
    per_page: 100,
  });

  return labels.map((l) => l.name);
}

export async function createLabels(
  ok: Octokit,
  repo: string,
  labels: Array<{ name: string; color?: string; description?: string }>,
): Promise<void> {
  const { issues } = ok.rest;

  for (const label of labels) {
    await createLabel(issues, repo, label);
  }
}

/** Creates one label, tolerating the 422 that means it already exists. */
async function createLabel(
  issues: IssuesApi,
  repo: string,
  label: { name: string; color?: string; description?: string },
): Promise<void> {
  const [owner, name] = split(repo);

  try {
    await issues.createLabel({
      owner,
      repo: name,
      name: label.name,
      color: label.color,
      description: label.description,
    });
  } catch (err) {
    if ((err as { status?: number }).status !== 422) {
      throw err;
    }
  }
}

export async function commentOnIssue(
  ok: Octokit,
  repo: string,
  number: number,
  body: string,
): Promise<PostedComment> {
  const [owner, name] = split(repo);
  const { issues } = ok.rest;

  const { data: posted } = await issues.createComment({
    owner,
    repo: name,
    issue_number: number,
    body,
  });

  return { id: Number(posted.id), url: posted.html_url };
}

export async function updateIssueComment(
  ok: Octokit,
  repo: string,
  id: number,
  body: string,
): Promise<void> {
  const [owner, name] = split(repo);
  const { issues } = ok.rest;

  await issues.updateComment({
    owner,
    repo: name,
    comment_id: id,
    body,
  });
}

export async function closeIssue(
  ok: Octokit,
  repo: string,
  number: number,
  reason: CloseReason = "completed",
): Promise<void> {
  const [owner, name] = split(repo);
  const { issues } = ok.rest;

  await issues.update({
    owner,
    repo: name,
    issue_number: number,
    state: "closed",
    state_reason: reason,
  });
}

export async function addIssueLabel(
  ok: Octokit,
  repo: string,
  number: number,
  label: string,
): Promise<void> {
  const [owner, name] = split(repo);
  const { issues } = ok.rest;

  await issues.addLabels({
    owner,
    repo: name,
    issue_number: number,
    labels: [label],
  });
}

export async function removeIssueLabel(
  ok: Octokit,
  repo: string,
  number: number,
  label: string,
): Promise<void> {
  const [owner, name] = split(repo);
  const { issues } = ok.rest;

  try {
    await issues.removeLabel({
      owner,
      repo: name,
      issue_number: number,
      name: label,
    });
  } catch {
    /* label might not exist */
  }
}
