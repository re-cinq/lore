import type { CommitChecks } from "./commit-checks.js";
import type { PullDraft, PullEdit } from "./pull-requests-port.js";
import type {
  PullRequestsPort,
  PullRef,
  PRReviewEvent,
  CreateReviewInput,
  MergeMethod,
  PullReview,
  ReviewComment,
  IssueComment,
  PullCommit,
  PullStats,
  CiConclusion,
  CheckRun,
  JobFailure,
  ReviewThread,
  PullFileChange,
  BranchRule,
  FileChangeSummary,
  BranchUpdate,
  BranchUpdateMethod,
  Mergeability,
} from "./pull-requests-port.js";

/** Canonical PR surface, repo-bound; thin facade over PullRequestsPort. */
export class PullRequests {
  constructor(
    private readonly repo: string,
    private readonly pulls: PullRequestsPort,
  ) {}

  list(): Promise<PullRef[]> {
    return this.pulls.list(this.repo);
  }

  listMergedSince(since: string): Promise<PullRef[]> {
    return this.pulls.listMergedSince(this.repo, since);
  }

  listByHead(branch: string): Promise<PullRef[]> {
    return this.pulls.listByHead(this.repo, branch);
  }

  get(number: number): Promise<PullRef | null> {
    return this.pulls.get(this.repo, number);
  }

  comment(number: number, body: string): Promise<void> {
    return this.pulls.comment(this.repo, number, body);
  }

  review(number: number, body: string, event: PRReviewEvent): Promise<void> {
    return this.pulls.review(this.repo, number, body, event);
  }

  createReview(number: number, input: CreateReviewInput): Promise<void> {
    return this.pulls.createReview(this.repo, number, input);
  }

  replyToReviewComment(
    number: number,
    commentId: number,
    body: string,
  ): Promise<void> {
    return this.pulls.replyToReviewComment(this.repo, number, commentId, body);
  }

  addLabel(number: number, label: string): Promise<void> {
    return this.pulls.addLabel(this.repo, number, label);
  }

  /** Takes the PR's GraphQL node id (`PullRef.nodeId`), not its number: the mutation is GraphQL-only. */
  enableAutoMerge(nodeId: string, method?: MergeMethod): Promise<void> {
    return this.pulls.enablePullRequestAutoMerge(nodeId, method, this.repo);
  }

  cancelAutoMerge(nodeId: string): Promise<void> {
    return this.pulls.disablePullRequestAutoMerge(nodeId, this.repo);
  }

  getBranchRule(branch: string): Promise<BranchRule> {
    return this.pulls.getBranchRule(this.repo, branch);
  }

  getMergeability(number: number): Promise<Mergeability> {
    return this.pulls.getMergeability(this.repo, number);
  }

  updateBranch(
    number: number,
    expectedHeadSha: string,
    updateMethod?: BranchUpdateMethod,
  ): Promise<BranchUpdate> {
    return this.pulls.updateBranch(
      this.repo,
      number,
      expectedHeadSha,
      updateMethod,
    );
  }

  merge(number: number, method?: MergeMethod): Promise<void> {
    return this.pulls.merge(this.repo, number, method);
  }

  open(branch: string, pr: PullDraft): Promise<PullRef> {
    return this.pulls.open(this.repo, branch, pr);
  }

  update(number: number, fields: PullEdit): Promise<PullRef> {
    return this.pulls.update(this.repo, number, fields);
  }

  markReady(number: number): Promise<void> {
    return this.pulls.markReady(this.repo, number);
  }

  close(number: number): Promise<void> {
    return this.pulls.close(this.repo, number);
  }

  getDiff(number: number): Promise<string> {
    return this.pulls.getDiff(this.repo, number);
  }

  listReviews(number: number): Promise<PullReview[]> {
    return this.pulls.listReviews(this.repo, number);
  }

  listComments(number: number): Promise<ReviewComment[]> {
    return this.pulls.listComments(this.repo, number);
  }

  listIssueComments(number: number): Promise<IssueComment[]> {
    return this.pulls.listIssueComments(this.repo, number);
  }

  listCommits(number: number): Promise<PullCommit[]> {
    return this.pulls.listCommits(this.repo, number);
  }

  isMerged(number: number): Promise<boolean> {
    return this.pulls.isMerged(this.repo, number);
  }

  isClosed(number: number): Promise<boolean> {
    return this.pulls.isClosed(this.repo, number);
  }

  getStats(number: number): Promise<PullStats> {
    return this.pulls.getStats(this.repo, number);
  }

  changedFileCount(base: string, head: string): Promise<number> {
    return this.pulls.changedFileCount(this.repo, base, head);
  }

  ciConclusion(ref: string): Promise<CiConclusion> {
    return this.pulls.ciConclusion(this.repo, ref);
  }

  checksOf(ref: string): Promise<CommitChecks> {
    return this.pulls.checksOf(this.repo, ref);
  }

  listFiles(number: number): Promise<string[]> {
    return this.pulls.listFiles(this.repo, number);
  }

  listFileChanges(number: number): Promise<PullFileChange[]> {
    return this.pulls.listFileChanges(this.repo, number);
  }

  netChange(base: string, head: string): Promise<FileChangeSummary[] | null> {
    return this.pulls.netChange(this.repo, base, head);
  }

  listChecks(ref: string): Promise<CheckRun[]> {
    return this.pulls.listChecks(this.repo, ref);
  }

  /** How a failed Actions job on this repo failed; null when GitHub will not say. */
  failedJob(jobId: number): Promise<JobFailure | null> {
    return this.pulls.failedJob(this.repo, jobId);
  }

  /** The workflow run a job on this repo belongs to and its attempt. */
  jobRun(jobId: number): Promise<{ runId: number; runAttempt: number }> {
    return this.pulls.jobRun(this.repo, jobId);
  }

  /** Asks GitHub to run again only the failed jobs of a run on this repo. */
  rerunFailedJobs(runId: number): Promise<void> {
    return this.pulls.rerunFailedJobs(this.repo, runId);
  }

  /** A job's raw log on this repo; null when GitHub will not show it. */
  jobLog(jobId: number): Promise<string | null> {
    return this.pulls.jobLog(this.repo, jobId);
  }

  /** The newest `limit` commits on one of this repo's branches, oldest first. */
  listBranchCommits(branch: string, limit: number): Promise<PullCommit[]> {
    return this.pulls.listBranchCommits(this.repo, branch, limit);
  }

  listReviewThreads(number: number): Promise<ReviewThread[]> {
    return this.pulls.listReviewThreads(this.repo, number);
  }

  /** Forwards the repo alongside the globally unique node id so the adapter selects the owner's App installation. */
  resolveReviewThread(threadId: string): Promise<void> {
    return this.pulls.resolveReviewThread(threadId, this.repo);
  }
}
