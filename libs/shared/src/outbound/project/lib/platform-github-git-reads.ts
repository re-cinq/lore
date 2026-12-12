import type { Octokit } from "octokit";
import type {
  CommitCheckRun,
  CommitChecks,
  CommitStatus,
} from "../pulls/commit-checks.js";
import type {
  ChangedFile,
  CommitInfo,
  CompareCommit,
  RefComparison,
  RepositoryFacts,
} from "./git-reads.js";
import { split, type GitHubId } from "./platform-github-support.js";

interface CheckRunRow {
  id: GitHubId;
  name: string;
  status: string;
  conclusion: string | null;
  app?: { slug?: string } | null;
}

interface StatusRow {
  context: string;
  state: string;
  description?: string | null;
  target_url?: string | null;
}

const COMPARE_COMMITS_PAGE = 100;

interface Comparison {
  base: string;
  head: string;
  commits?: boolean;
}

/** Repository, ref comparison, commit file and commit CI reads for PlatformGitHub. */

export async function repository(
  ok: Octokit,
  repo: string,
): Promise<RepositoryFacts> {
  const [owner, name] = split(repo);
  const { repos } = ok.rest;
  const { data: facts } = await repos.get({ owner, repo: name });

  return {
    defaultBranch: facts.default_branch,
    visibility: (facts.visibility ??
      (facts.private ? "private" : "public")) as RepositoryFacts["visibility"],
  };
}

export async function compareRefs(
  ok: Octokit,
  repo: string,
  { base, head, commits = false }: Comparison,
): Promise<RefComparison> {
  const { repos } = ok.rest;
  const { data: comparison } = await repos.compareCommitsWithBasehead({
    ...repoTarget(repo),
    basehead: `${base}...${head}`,
    ...(commits ? { per_page: COMPARE_COMMITS_PAGE } : {}),
  });
  const compared = {
    ahead: comparison.ahead_by,
    behind: comparison.behind_by,
    files: (comparison.files ?? []).map(changedFileOf),
  };

  return commits
    ? { ...compared, commits: comparison.commits.map(compareCommitOf) }
    : compared;
}

export async function commitInfo(
  ok: Octokit,
  repo: string,
  sha: string,
): Promise<CommitInfo> {
  const { repos } = ok.rest;
  const { data: commit } = await repos.getCommit({
    ...repoTarget(repo),
    ref: sha,
  });

  return {
    sha: commit.sha,
    message: commit.commit.message,
    parents: commit.parents.map((parent) => parent.sha),
  };
}

export async function commitFiles(
  ok: Octokit,
  repo: string,
  sha: string,
): Promise<ChangedFile[]> {
  const { repos } = ok.rest;
  const { data: commit } = await repos.getCommit({
    ...repoTarget(repo),
    ref: sha,
  });

  return (commit.files ?? []).map(changedFileOf);
}

export async function checksOf(
  ok: Octokit,
  repo: string,
  ref: string,
): Promise<CommitChecks> {
  const ask = { ...repoTarget(repo), ref, per_page: 100 };
  const { checks, repos } = ok.rest;
  const [runs, combined] = await Promise.all([
    ok.paginate(checks.listForRef, ask),
    repos.getCombinedStatusForRef(ask).catch(withoutStatusPermission),
  ]);

  return {
    checkRuns: runs.map(checkRunOf),
    statuses: (combined?.data.statuses ?? []).map(statusOf),
  };
}

function repoTarget(repo: string): { owner: string; repo: string } {
  const [owner, name] = split(repo);

  return { owner, repo: name };
}

function checkRunOf(run: CheckRunRow): CommitCheckRun {
  return {
    id: Number(run.id),
    name: run.name,
    status: run.status,
    conclusion: run.conclusion,
    app: run.app?.slug ?? null,
  };
}

function statusOf(status: StatusRow): CommitStatus {
  return {
    context: status.context,
    state: status.state,
    description: status.description ?? null,
    targetUrl: status.target_url ?? null,
  };
}

function compareCommitOf(listed: {
  sha: string;
  commit: { message: string; author?: { name?: string } | null };
  author?: { login?: string } | null;
}): CompareCommit {
  const { sha, commit, author } = listed;

  return {
    sha,
    message: commit.message,
    author: author?.login ?? commit.author?.name ?? null,
  };
}

function changedFileOf(file: { filename: string; status?: string }) {
  return { filename: file.filename, status: file.status ?? "" };
}

/** An installation without the commit-statuses permission answers 403; its check runs still stand. */
function withoutStatusPermission(err: unknown): undefined {
  if ((err as { status?: number }).status !== 403) {
    throw err;
  }

  console.warn(
    "[github] commit statuses unreadable (403): the GitHub App lacks the statuses permission",
  );

  return undefined;
}
