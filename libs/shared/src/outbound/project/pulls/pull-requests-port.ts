// No-clone PR lifecycle port; consumed by auto-merge + code-review choreography (API-only, never clone). Implemented by lib/platform-github alongside GitHubPort.

import type { CommitChecks } from "./commit-checks.js";

export type { CommitChecks };

export type PRReviewEvent = "APPROVE" | "REQUEST_CHANGES" | "COMMENT";

/** One inline comment in a review — rendered from a structured finding. */
export interface ReviewCommentInput {
  path: string;
  line: number;
  side?: "LEFT" | "RIGHT";
  body: string;
}

/** A single review carrying a body + an array of inline comments (reviews API). */
export interface CreateReviewInput {
  commitId?: string;
  event: PRReviewEvent;
  body: string;
  comments: ReviewCommentInput[];
}
export type MergeMethod = "squash" | "merge" | "rebase";

/** Aggregate GitHub Actions conclusion for a ref — the deterministic gate (ADR-031 D3); "none" = no checks configured. */
export type CiConclusion = "success" | "failure" | "pending" | "none";

/** What a branch's protection asks of a PR before it may merge: rulesets and classic protection together, the stricter of each. */
export interface BranchRule {
  requiredApprovals: number;
  codeOwnersReview: boolean;
  requiredChecks: string[];
  /** False when classic protection answered 403 (App lacks Administration: read), so 0 required approvals from rulesets alone cannot prove the branch is unprotected. */
  classicProtectionReadable?: boolean;
  /** True when a ruleset or classic protection requires branches to be up to date with the base before merging, so GitHub itself keeps green checks from running on an old base. */
  requiresUpToDate?: boolean;
  /** True when a ruleset or classic protection wants every conversation resolved before merging. GitHub then refuses the merge while any review thread is unresolved, an outdated one included. */
  requiresConversationResolution?: boolean;
}

/** GitHub's own verdict on a PR: `mergeable` is null while GitHub is still computing; `state` is its `mergeable_state` (clean, blocked, behind, dirty, unstable, unknown…). */
export interface Mergeability {
  mergeable: boolean | null;
  state: string;
}

/** What GitHub answered a request to put a pull request's branch on its base: done, or why not (a conflict, a moved head, a pull request it cannot read). */
export type BranchUpdate =
  { updated: true } | { updated: false; reason: string };

/** How GitHub puts the base into a branch: `REBASE` replays the branch on it, `MERGE` merges the base into the head (the "Update branch" button). */
export type BranchUpdateMethod = "REBASE" | "MERGE";

export interface PullRef {
  repo: string;
  number: number;
  title: string;
  branch: string;
  state: "open" | "closed" | "merged";
  labels: string[];
  url: string;
  /** PR author login (`<slug>[bot]` for App-authored PRs). Absent on legacy doubles. */
  author?: string;
  /** The author's GitHub numeric user id: a run started for the pull request by an event that names no person is recorded against it. Absent on legacy doubles. */
  authorId?: number;
  /** Draft flag — the code-review gate skips drafts. Absent on legacy doubles. */
  draft?: boolean;
  /** Head commit sha — the PR-check publisher attaches the check to it. Absent on legacy doubles. */
  headSha?: string;
  /** GitHub's mergeability: false when the PR conflicts with its base, null while GitHub is still computing it, absent from list reads (only `get` returns it). A conflicting PR gets no workflow run at all. */
  mergeable?: boolean | null;
  /** ISO merge time; present on a merged PR read from octokit, absent on open PRs and legacy doubles. */
  mergedAt?: string;
  /** The commit the merge made on the base branch; only on a merged PR read from octokit. GitHub records `mergedAt` up to seconds after that commit's own time. */
  mergeSha?: string;
  /** ISO time the PR was closed or merged; absent while open. */
  closedAt?: string;
  /** ISO time the PR was opened: the auto-merge loop's minimum age counts from it. Absent on legacy doubles. */
  createdAt?: string;
  /** `owner/name` of the repository the head branch lives in: another repository's name marks a fork, whose branch Lore cannot push to. Absent on legacy doubles. */
  headRepo?: string;
  /** GraphQL Node ID of the pull request, used for mutations like enablePullRequestAutoMerge. */
  nodeId?: string;
  /** The branch the PR merges into: its branch rule decides whether auto-merge may be armed. Absent on legacy doubles. */
  baseBranch?: string;
  /** PR body (octokit adapter only; GitHub returns null if empty) — the digest reads its closing keywords. */
  body?: string;
  /** GitHub's native auto-merge is armed on the PR; absent on legacy doubles. */
  autoMerge?: boolean;
}

export interface PullReview {
  id: number;
  state: string;
  body: string;
  user: string;
  submitted_at: string;
}

export interface ReviewComment {
  id: number;
  path: string;
  line: number | null;
  body: string;
  user: string;
  created_at: string;
  /** The submitted review this inline comment belongs to. Absent on legacy doubles. */
  review_id?: number | null;
  /** The comment that opened the thread this one replies in; null on the opening comment itself. GitHub takes a reply only against that first comment. */
  in_reply_to_id?: number | null;
}

export interface IssueComment {
  /** What an edit of the comment names it by. */
  id: number;
  body: string;
  user: string;
  created_at: string;
}

export interface PullCommit {
  sha: string;
  message: string;
  date: string;
}

/** A raw GitHub Actions check run — the policy predicate lives in the caller. */
export interface CheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  /** GitHub's id for the run. For a GitHub Actions run it is also the job id, which is how the job's steps and log are found. */
  id?: number;
  /** Slug of the app that published the run; `github-actions` marks a run whose job can be read. */
  app?: string;
  /** What the job reported about itself. Optional: only the CI-feedback path reads it, and every in-memory double predates it. */
  output?: { title: string | null; summary: string | null };
  /** For a failed GitHub Actions job, what the job itself says about the failure. Filled in only on a red verdict, because reading it costs two more requests per job. */
  jobFailure?: JobFailure;
}

/** How an Actions job failed, read from the job because its check run reports nothing: the failure annotations it published (`path:line message` — the one thing that names WHERE), the steps that failed, and what the failing one printed. */
export interface JobFailure {
  annotations: string[];
  steps: string[];
  tail: string[];
  /** The reads GitHub refused, each as `what (status)` — so an empty part reads as "could not be read", not as "said nothing". */
  unreadable?: string[];
}

/** One inline comment inside a review thread — the GraphQL node, REST-mappable. */
export interface ReviewThreadComment {
  /** REST review-comment id (GraphQL databaseId) — join key back to {@link ReviewComment.id} so a REST reply can find its thread. */
  databaseId: number | null;
  /** The commenter's login (an App's slug for an App); absent where the read did not ask. */
  author?: string | null;
  /** The commit the comment was written on, so what changed since it can be read. */
  commitSha?: string | null;
}

/** One PR review thread (GraphQL-only — resolution state has no REST read); id is the GraphQL node id, pass to resolveReviewThread. */
export interface ReviewThread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  /** The file the thread sits on; null for a thread on no file. */
  path?: string | null;
  comments: ReviewThreadComment[];
}

export interface PullStats {
  files_changed: number;
  additions: number;
  deletions: number;
  comments: number;
  merged_at: string | null;
  created_at: string;
}

/** One changed file on a PR: what GitHub's files listing knows about it, patch included (null for binaries and files past GitHub's diff cap). */
/** One file of a change as GitHub's compare reports it; no patch for a binary or very large file. */
export interface FileChangeSummary {
  filename: string;
  status: string;
  patch?: string;
}

export interface PullFileChange {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string | null;
  previousFilename?: string;
}

/** Everything a pull request needs at creation beyond its branch. */
/** What a pull request update rewrites; a field left out stays as it is. */
export interface PullEdit {
  title?: string;
  body?: string;
  base?: string;
  state?: "open" | "closed";
}

export interface PullDraft {
  title: string;
  body: string;
  /** The branch the pull request targets — the repository's default branch, resolved by the caller; no silent fallback. */
  base: string;
  labels?: string[];
  /** Open as a draft — both review entry points gate on draft !== true, letting a line push repeatedly before review. */
  draft?: boolean;
}

export interface PullRequestsPort {
  list(repo: string): Promise<PullRef[]>;
  /** PRs merged at or after `since` (ISO), newest first — the digest's "implemented" window; pages stop once GitHub's updated-at order passes the cutoff. */
  listMergedSince(repo: string, since: string): Promise<PullRef[]>;
  /** Every PR, open, merged or closed, whose head is `branch` of the repository itself, newest first. */
  listByHead(repo: string, branch: string): Promise<PullRef[]>;
  get(repo: string, number: number): Promise<PullRef | null>;
  comment(repo: string, number: number, body: string): Promise<void>;
  updateIssueComment(repo: string, id: number, body: string): Promise<void>;
  review(
    repo: string,
    number: number,
    body: string,
    event: PRReviewEvent,
  ): Promise<void>;
  /** Post one review carrying an array of inline (line-level) comments. */
  createReview(
    repo: string,
    number: number,
    input: CreateReviewInput,
  ): Promise<void>;
  /** Reply in-thread to a review comment; the refine node emits the text, the Floor posts it (the agent pod has no gh). */
  replyToReviewComment(
    repo: string,
    number: number,
    commentId: number,
    body: string,
  ): Promise<void>;
  addLabel(repo: string, number: number, label: string): Promise<void>;
  merge(repo: string, number: number, method?: MergeMethod): Promise<void>;
  enablePullRequestAutoMerge(
    prId: string,
    mergeMethod?: MergeMethod,
    repo?: string,
  ): Promise<void>;
  disablePullRequestAutoMerge(prId: string, repo?: string): Promise<void>;
  open(repo: string, branch: string, pr: PullDraft): Promise<PullRef>;
  /** Rewrite a pull request's title, body, base branch and/or state; answers the pull as it stands after. */
  update(repo: string, number: number, fields: PullEdit): Promise<PullRef>;
  /** Takes a PR out of draft (starts code review); GraphQL-only (REST has no draft field), idempotent since GitHub errors the mutation on an already-ready PR. */
  markReady(repo: string, number: number): Promise<void>;
  /** Closes a pull request without merging it. */
  close(repo: string, number: number): Promise<void>;
  // reads
  getDiff(repo: string, number: number): Promise<string>;
  listReviews(repo: string, number: number): Promise<PullReview[]>;
  listComments(repo: string, number: number): Promise<ReviewComment[]>;
  listIssueComments(repo: string, number: number): Promise<IssueComment[]>;
  listCommits(repo: string, number: number): Promise<PullCommit[]>;
  isMerged(repo: string, number: number): Promise<boolean>;
  isClosed(repo: string, number: number): Promise<boolean>;
  getStats(repo: string, number: number): Promise<PullStats>;
  getBranchRule(repo: string, branch: string): Promise<BranchRule>;
  getMergeability(repo: string, number: number): Promise<Mergeability>;
  /** Has GitHub rebase the pull request's branch onto its base, only while its head is still `expectedHeadSha`; a refusal is an answer, never a throw. */
  updateBranch(
    repo: string,
    number: number,
    expectedHeadSha: string,
    updateMethod?: BranchUpdateMethod,
  ): Promise<BranchUpdate>;
  /** Files differing between two refs; agent-watcher uses it for the no-changes vs PR decision (Agent.status carries no changedFiles). */
  changedFileCount(repo: string, base: string, head: string): Promise<number>;
  /** Aggregate GitHub Actions conclusion for a ref — the deterministic gate (D3). */
  ciConclusion(repo: string, ref: string): Promise<CiConclusion>;
  /** Every changed filename on a PR, paginated so auto-merge's path gate can't silently truncate a large PR at one API page. */
  listFiles(repo: string, number: number): Promise<string[]>;
  /** The PR's file list by name, paginated — the spec-mandated entry point for CODEOWNERS matching. */
  getChangedFiles(repo: string, number: number): Promise<string[]>;
  /** Every changed file with status, line counts and unified patch — the same paginated read as listFiles, kept whole. */
  listFileChanges(repo: string, number: number): Promise<PullFileChange[]>;
  /** What `head` changes against `base` as of their merge base (GitHub's three-dot compare), file by file; null when GitHub cannot compare them. */
  netChange(
    repo: string,
    base: string,
    head: string,
  ): Promise<FileChangeSummary[] | null>;
  /** Every check run for a ref, paginated raw — the gate predicate (stricter than ciConclusion) stays in the caller. */
  listChecks(repo: string, ref: string): Promise<CheckRun[]>;
  /** How a failed GitHub Actions job failed, read from the job itself; null when GitHub will not say. */
  failedJob(repo: string, jobId: number): Promise<JobFailure | null>;
  /** A ref's check runs and commit statuses as two lists. */
  checksOf(repo: string, ref: string): Promise<CommitChecks>;
  /** The workflow run a job belongs to and the attempt it ran in. */
  jobRun(
    repo: string,
    jobId: number,
  ): Promise<{ runId: number; runAttempt: number }>;
  /** Asks GitHub to run again only the failed jobs of a workflow run. */
  rerunFailedJobs(repo: string, runId: number): Promise<void>;
  /** The newest `limit` commits on a branch, oldest first as listCommits orders them — so a verdict on a branch with no pull request finds its judged sha the same way. */
  listBranchCommits(
    repo: string,
    branch: string,
    limit: number,
  ): Promise<PullCommit[]>;
  /** A GitHub Actions job's raw log, for a reader who needs more than the failing step's tail; null when GitHub will not show it. */
  jobLog(repo: string, jobId: number): Promise<string | null>;
  /** Every review thread on a PR — GraphQL, since resolution has no REST read. */
  listReviewThreads(repo: string, number: number): Promise<ReviewThread[]>;
  /** Mark one thread resolved; threadId is the GraphQL node id from listReviewThreads, and repo selects the owner's App installation when known. */
  resolveReviewThread(threadId: string, repo?: string): Promise<void>;
}

/** The pull request reads and writes the public mirror's sync needs. */
export type SyncPulls = Pick<
  PullRequestsPort,
  "listByHead" | "open" | "comment" | "listIssueComments"
>;
