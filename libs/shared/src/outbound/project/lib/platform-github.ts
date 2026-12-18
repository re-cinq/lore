import { enforceTrue } from "../../../lib/enforce.js";
/* eslint-disable max-lines -- one class implementing two ports, one delegating method per port method: the length IS the port surface, and splitting the class would put half of GitHub in one file and half in another. */
import { mergedPullsTouching } from "./platform-github-pulls-touching.js";
import {
  installationOfRepo,
  repoNamedOnGithub,
} from "./platform-github-repo-installation.js";
import { searchCode } from "./platform-github-code-search.js";
import { listHooks } from "./platform-github-hooks.js";
import { listEveryIssueComment } from "./platform-github-issue-comments.js";
import { getIssueCommentStrict } from "./platform-github-comment-strict.js";
import {
  getFileContentStrict,
  getIssueStrict,
} from "./platform-github-read-strict.js";
import type { Octokit } from "octokit";
import type {
  BranchHistoryOptions,
  TrackerActivityOptions,
  CommitDetail,
  CreateBranchOptions,
  FileChange,
} from "./github-port.js";
import type { PullDraft, PullEdit } from "../pulls/pull-requests-port.js";
import {
  buildOctokit,
  installationIdFor,
  octokitOptions,
} from "./platform-github-auth.js";
import type { GithubInstallationsRepository } from "../github-installations/github-installations-port.js";
import type { TrackedEntry } from "../../../domain/github-entries.js";
import type { ReleaseEntry, TagEntry } from "../../../domain/github-entries.js";
import type { RepoHook } from "../../../domain/webhook-status.js";
import type {
  GitHubPort,
  PostedComment,
  IssueCommentWithAuthor,
  GitHubReleasePort,
  ReleaseEdit,
  ReleaseInput,
  ReleaseRecord,
  IssueCommentFacts,
  IssueRef,
  IssueFilter,
  IssueState,
  IssueEvent,
  CloseReason,
  IssueEdit,
  CheckRunInput,
  CodeMatch,
  LinkedPullRequest,
} from "./github-port.js";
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
  ReviewThread,
  PullFileChange,
  BranchRule,
  FileChangeSummary,
  BranchUpdate,
  BranchUpdateMethod,
  Mergeability,
} from "../pulls/pull-requests-port.js";
import { defaultBranch as fetchDefaultBranch } from "./platform-github-support.js";
import * as issues from "./platform-github-issues.js";
import { listIssueEvents } from "./platform-github-issue-events.js";
import * as issueLinks from "./platform-github-issue-links.js";
import * as branchCreate from "./platform-github-branch-create.js";
import * as repoContent from "./platform-github-repo-content.js";
import { listBranchHistory } from "./platform-github-history.js";
import { listTrackerActivity } from "./platform-github-tracker.js";
import * as releases from "./platform-github-releases.js";
import * as repoConfig from "./platform-github-repo-config.js";
import * as pullsRead from "./platform-github-pulls-read.js";
import * as branchRule from "./platform-github-branch-rule.js";
import * as pullsReviewReads from "./platform-github-pulls-review-reads.js";
import * as pullsWrite from "./platform-github-pulls-write.js";
import * as actionsReads from "./platform-github-actions.js";
import * as gitReads from "./platform-github-git-reads.js";
import * as gitData from "./platform-github-git-data.js";
import type { BranchHead, GitCommitDraft, ResetGuard } from "./git-writes.js";
import type { CommitChecks } from "../pulls/commit-checks.js";
import type {
  ChangedFile,
  CommitInfo,
  RefComparison,
  RepositoryFacts,
} from "./git-reads.js";

export const MINT_WAIT_LIMIT_MS = 15_000;
export const MINT_QUEUE_LIMIT = 200;

export type { IssueState, CloseReason };

/** One GitHub adapter satisfying BOTH GitHubPort and PullRequestsPort (auth relocated from mcp-server/github-client.ts, REST from agent/github.ts); octokit is imported lazily so the module loads where it's absent. Method bodies delegate to the sibling `platform-github-*` modules, grouped by job (issues, repo content/config, PR reads, PR review reads, PR writes). */
export class PlatformGitHub
  implements GitHubPort, GitHubReleasePort, PullRequestsPort
{
  readonly name = "github";
  private readonly clients = new Map<string, Promise<Octokit>>();

  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly installations?: GithubInstallationsRepository,
    private readonly defaultRepo?: string,
  ) {}

  isConfigured(): boolean {
    const {
      GITHUB_APP_ID,
      GITHUB_APP_PRIVATE_KEY,
      GITHUB_APP_INSTALLATION_ID,
      GITHUB_TOKEN,
    } = this.env;

    return (
      (!!GITHUB_APP_ID &&
        !!GITHUB_APP_PRIVATE_KEY &&
        (!!GITHUB_APP_INSTALLATION_ID || !!this.installations)) ||
      !!GITHUB_TOKEN
    );
  }

  // ── GitHubPort: issues ────────────────────────────────────────────────

  async listIssues(repo: string, filter?: IssueFilter): Promise<IssueRef[]> {
    return issues.listIssues(await this.octo(repo), repo, filter);
  }

  async getIssue(repo: string, number: number): Promise<IssueRef | null> {
    return issues.getIssue(await this.octo(repo), repo, number);
  }

  /** `getIssue` that throws every failure but GitHub's 404 and 410, for a caller that must not take an outage for a missing issue. */
  async getIssueStrict(repo: string, number: number): Promise<IssueRef | null> {
    return getIssueStrict(await this.octo(repo), repo, number);
  }

  /** One issue comment, null only for GitHub's 404 or 410; any other failure throws. */
  async getIssueCommentStrict(
    repo: string,
    commentId: number,
  ): Promise<IssueCommentFacts | null> {
    return getIssueCommentStrict(await this.octo(repo), repo, commentId);
  }

  async getIssueLabels(repo: string, number: number): Promise<string[]> {
    return issues.getIssueLabels(await this.octo(repo), repo, number);
  }

  async listIssueEvents(repo: string, number: number): Promise<IssueEvent[]> {
    return listIssueEvents(await this.octo(repo), repo, number);
  }

  async listLinkedPullRequests(
    repo: string,
    number: number,
  ): Promise<LinkedPullRequest[]> {
    return issueLinks.listLinkedPullRequests(
      await this.octo(repo),
      repo,
      number,
    );
  }

  async listOpenBlockers(repo: string, number: number): Promise<number[]> {
    return issues.listOpenBlockers(await this.octo(repo), repo, number);
  }

  async createIssue(
    repo: string,
    title: string,
    body: string,
    labels: string[] = ["lore-managed"],
  ): Promise<IssueRef> {
    return issues.createIssue(await this.octo(repo), repo, {
      title,
      body,
      labels,
    });
  }

  async addSubIssue(
    repo: string,
    parentNumber: number,
    childNumber: number,
  ): Promise<void> {
    return issueLinks.addSubIssue(
      await this.octo(repo),
      repo,
      parentNumber,
      childNumber,
    );
  }

  async updateIssue(
    repo: string,
    number: number,
    edit: IssueEdit,
  ): Promise<void> {
    return issueLinks.updateIssue(await this.octo(repo), repo, number, edit);
  }

  async listLabels(repo: string): Promise<string[]> {
    return issues.listLabels(await this.octo(repo), repo);
  }

  async createLabels(
    repo: string,
    labels: Array<{ name: string; color?: string; description?: string }>,
  ): Promise<void> {
    return issues.createLabels(await this.octo(repo), repo, labels);
  }

  async commentOnIssue(
    repo: string,
    number: number,
    body: string,
  ): Promise<PostedComment> {
    return issues.commentOnIssue(await this.octo(repo), repo, number, body);
  }

  async listEveryIssueComment(
    repo: string,
    number: number,
  ): Promise<IssueCommentWithAuthor[]> {
    return listEveryIssueComment(await this.octo(repo), repo, number);
  }

  /** Revokes an installation token at GitHub (`DELETE /installation/token`), authenticated with that token itself; resolves on GitHub's confirmation and throws otherwise (specs/machine-callers-own-credentials FR-456). */
  async revokeInstallationToken(token: string): Promise<void> {
    const { Octokit } = await import("octokit");
    const client = new Octokit({
      ...octokitOptions(this.env),
      auth: token,
      throttle: { enabled: false },
      retry: { enabled: false },
    });

    await client.request("DELETE /installation/token");
  }

  async updateIssueComment(
    repo: string,
    id: number,
    body: string,
  ): Promise<void> {
    return issues.updateIssueComment(await this.octo(repo), repo, id, body);
  }

  async closeIssue(
    repo: string,
    number: number,
    reason: CloseReason = "completed",
  ): Promise<void> {
    return issues.closeIssue(await this.octo(repo), repo, number, reason);
  }

  async addIssueLabel(
    repo: string,
    number: number,
    label: string,
  ): Promise<void> {
    return issues.addIssueLabel(await this.octo(repo), repo, number, label);
  }

  async removeIssueLabel(
    repo: string,
    number: number,
    label: string,
  ): Promise<void> {
    return issues.removeIssueLabel(await this.octo(repo), repo, number, label);
  }

  // ── GitHubPort: repo content/branches ───────────────────────────────

  async getFileContent(
    repo: string,
    path: string,
    ref?: string,
  ): Promise<string | null> {
    return repoContent.getFileContent(await this.octo(repo), repo, path, ref);
  }

  async getFileContentStrict(
    repo: string,
    path: string,
    ref: string,
  ): Promise<string | null> {
    return getFileContentStrict(await this.octo(repo), repo, path, ref);
  }

  async listDirectory(repo: string, path: string): Promise<string[]> {
    return repoContent.listDirectory(await this.octo(repo), repo, path);
  }

  async listTree(repo: string, ref?: string): Promise<string[]> {
    return repoContent.listTree(await this.octo(repo), repo, ref);
  }

  getDefaultBranch(repo: string): Promise<string> {
    return this.octo(repo).then((ok) => fetchDefaultBranch(ok, repo));
  }

  async branchHeadSha(repo: string, branch: string): Promise<string> {
    const { git } = (await this.octo(repo)).rest;

    return branchCreate.branchHeadSha(git, repo, branch);
  }

  async commitEmailOf(repo: string, login: string): Promise<string | null> {
    return repoContent.commitEmailOf(await this.octo(repo), repo, login);
  }

  async listBranchHistory(
    repo: string,
    branch: string,
    opts: BranchHistoryOptions,
  ): Promise<CommitDetail[]> {
    return listBranchHistory(await this.octo(repo), repo, branch, opts);
  }

  async listTrackerActivity(
    repo: string,
    opts: TrackerActivityOptions,
  ): Promise<TrackedEntry[]> {
    return listTrackerActivity(await this.octo(repo), repo, opts);
  }

  async listReleases(repo: string): Promise<ReleaseEntry[]> {
    return releases.listReleases(await this.octo(repo), repo);
  }

  async listHooks(repo: string): Promise<RepoHook[]> {
    return listHooks(await this.octo(repo), repo);
  }

  async listTags(repo: string): Promise<TagEntry[]> {
    return releases.listTags(await this.octo(repo), repo);
  }

  async createTagRef(repo: string, tag: string, sha: string): Promise<void> {
    return releases.createTagRef(await this.octo(repo), repo, tag, sha);
  }

  async createRelease(
    repo: string,
    input: ReleaseInput,
  ): Promise<ReleaseRecord> {
    return releases.createRelease(await this.octo(repo), repo, input);
  }

  async releaseByTag(repo: string, tag: string): Promise<ReleaseRecord | null> {
    return releases.releaseByTag(await this.octo(repo), repo, tag);
  }

  async updateRelease(
    repo: string,
    id: number,
    edit: ReleaseEdit,
  ): Promise<ReleaseRecord> {
    return releases.updateRelease(await this.octo(repo), repo, id, edit);
  }

  async repoVariable(repo: string, name: string): Promise<string | null> {
    return releases.repoVariable(await this.octo(repo), repo, name);
  }

  async branchExists(repo: string, branch: string): Promise<boolean> {
    return repoContent.branchExists(await this.octo(repo), repo, branch);
  }

  async branchMerged(
    repo: string,
    branch: string,
  ): Promise<boolean | undefined> {
    return repoContent.branchMerged(await this.octo(repo), repo, branch);
  }

  async branchBehindBy(
    repo: string,
    branch: string,
  ): Promise<number | undefined> {
    return repoContent.branchBehindBy(await this.octo(repo), repo, branch);
  }

  async createBranch(
    repo: string,
    branch: string,
    base = "main",
    options?: CreateBranchOptions,
  ): Promise<void> {
    const ok = await this.octo(repo);
    const { keepExisting, onlyIfHead: head, baseSha: sha } = options ?? {};
    const from = sha ? { sha } : base;

    if (head) {
      const cut = { branch, base: from, head };

      return branchCreate.recreateBranchAt(ok, repo, cut);
    }
    const create = keepExisting
      ? branchCreate.createNewBranch
      : branchCreate.createBranch;

    return create(ok, repo, branch, from);
  }

  async deleteBranch(repo: string, branch: string): Promise<void> {
    return branchCreate.deleteBranch(await this.octo(repo), repo, branch);
  }

  async commitFile(
    repo: string,
    branch: string,
    change: FileChange,
  ): Promise<void> {
    return repoContent.commitFile(await this.octo(repo), repo, branch, change);
  }

  async deleteFile(
    repo: string,
    branch: string,
    change: Omit<FileChange, "content">,
  ): Promise<boolean> {
    return repoContent.deleteFile(await this.octo(repo), repo, branch, change);
  }

  async mergedPullsTouching(repo: string, path: string): Promise<PullRef[]> {
    return mergedPullsTouching(await this.octo(repo), repo, path);
  }

  async searchCode(repo: string, term: string): Promise<CodeMatch[]> {
    return searchCode(await this.octo(repo), repo, term);
  }

  async upsertCheckRun(repo: string, input: CheckRunInput): Promise<void> {
    return repoConfig.upsertCheckRun(await this.octo(repo), repo, input);
  }

  async setRepoVariable(
    repo: string,
    name: string,
    value: string,
  ): Promise<void> {
    return repoConfig.setRepoVariable(await this.octo(repo), repo, name, value);
  }

  async setRepoSecret(
    repo: string,
    name: string,
    value: string,
  ): Promise<void> {
    return repoConfig.setRepoSecret(await this.octo(repo), repo, name, value);
  }

  async deleteRepoSecret(repo: string, name: string): Promise<void> {
    return repoConfig.deleteRepoSecret(await this.octo(repo), repo, name);
  }

  async workflowState(
    repo: string,
    file: string,
  ): Promise<repoConfig.WorkflowState> {
    return repoConfig.workflowState(await this.octo(repo), repo, file);
  }

  async enableWorkflow(repo: string, file: string): Promise<void> {
    return repoConfig.enableWorkflow(await this.octo(repo), repo, file);
  }

  async dispatchWorkflow(
    repo: string,
    file: string,
    ref: string,
  ): Promise<void> {
    return repoConfig.dispatchWorkflow(await this.octo(repo), repo, file, ref);
  }

  // ── PullRequestsPort: reads ─────────────────────────────────────────

  async list(repo: string): Promise<PullRef[]> {
    return pullsRead.list(await this.octo(repo), repo);
  }

  async listByHead(repo: string, branch: string): Promise<PullRef[]> {
    return pullsRead.listByHead(await this.octo(repo), repo, branch);
  }

  async listMergedSince(repo: string, since: string): Promise<PullRef[]> {
    return pullsRead.listMergedSince(await this.octo(repo), repo, since);
  }

  async get(repo: string, number: number): Promise<PullRef | null> {
    return pullsRead.get(await this.octo(repo), repo, number);
  }

  async getDiff(repo: string, number: number): Promise<string> {
    return pullsRead.getDiff(await this.octo(repo), repo, number);
  }

  async listCommits(repo: string, number: number): Promise<PullCommit[]> {
    return pullsRead.listCommits(await this.octo(repo), repo, number);
  }

  async isMerged(repo: string, number: number): Promise<boolean> {
    return pullsRead.isMerged(await this.octo(repo), repo, number);
  }

  async isClosed(repo: string, number: number): Promise<boolean> {
    return pullsRead.isClosed(await this.octo(repo), repo, number);
  }

  async getStats(repo: string, number: number): Promise<PullStats> {
    return pullsRead.getStats(await this.octo(repo), repo, number);
  }

  async getBranchRule(repo: string, branch: string): Promise<BranchRule> {
    return branchRule.getBranchRule(await this.octo(repo), repo, branch);
  }

  async getMergeability(repo: string, number: number): Promise<Mergeability> {
    return branchRule.getMergeability(await this.octo(repo), repo, number);
  }

  async updateBranch(
    repo: string,
    number: number,
    expectedHeadSha: string,
    updateMethod?: BranchUpdateMethod,
  ): Promise<BranchUpdate> {
    return pullsWrite.updateBranch(await this.octo(repo), repo, number, {
      headSha: expectedHeadSha,
      updateMethod,
    });
  }

  async changedFileCount(
    repo: string,
    base: string,
    head: string,
  ): Promise<number> {
    return pullsRead.changedFileCount(await this.octo(repo), repo, base, head);
  }

  async listFiles(repo: string, number: number): Promise<string[]> {
    return pullsRead.listFiles(await this.octo(repo), repo, number);
  }

  async getChangedFiles(repo: string, number: number): Promise<string[]> {
    return pullsRead.getChangedFiles(await this.octo(repo), repo, number);
  }

  async listFileChanges(
    repo: string,
    number: number,
  ): Promise<PullFileChange[]> {
    return pullsRead.listFileChanges(await this.octo(repo), repo, number);
  }

  async netChange(
    repo: string,
    base: string,
    head: string,
  ): Promise<FileChangeSummary[] | null> {
    return pullsRead.netChange(await this.octo(repo), repo, base, head);
  }

  // ── PullRequestsPort: reviews/comments/CI ───────────────────────────

  async listReviews(repo: string, number: number): Promise<PullReview[]> {
    return pullsReviewReads.listReviews(await this.octo(repo), repo, number);
  }

  async listComments(repo: string, number: number): Promise<ReviewComment[]> {
    return pullsReviewReads.listComments(await this.octo(repo), repo, number);
  }

  async listReviewThreads(
    repo: string,
    number: number,
  ): Promise<ReviewThread[]> {
    return pullsReviewReads.listReviewThreads(
      await this.octo(repo),
      repo,
      number,
    );
  }

  async listIssueComments(
    repo: string,
    number: number,
  ): Promise<IssueComment[]> {
    return pullsReviewReads.listIssueComments(
      await this.octo(repo),
      repo,
      number,
    );
  }

  listChecks(repo: string, ref: string): Promise<CheckRun[]> {
    return this.octo(repo).then((ok) =>
      pullsReviewReads.checkRuns(ok, repo, ref),
    );
  }

  async failedJob(repo: string, jobId: number) {
    return actionsReads.failedJob(await this.octo(repo), repo, jobId);
  }

  async jobRun(repo: string, jobId: number) {
    return actionsReads.jobRun(await this.octo(repo), repo, jobId);
  }

  async rerunFailedJobs(repo: string, runId: number) {
    return actionsReads.rerunFailedJobs(await this.octo(repo), repo, runId);
  }

  async jobLog(repo: string, jobId: number): Promise<string | null> {
    return actionsReads.jobLog(await this.octo(repo), repo, jobId);
  }

  async listBranchCommits(
    repo: string,
    branch: string,
    limit: number,
  ): Promise<PullCommit[]> {
    return pullsRead.listBranchCommits(
      await this.octo(repo),
      repo,
      branch,
      limit,
    );
  }

  async repository(repo: string): Promise<RepositoryFacts> {
    return gitReads.repository(await this.octo(repo), repo);
  }

  async createBranchAt(
    repo: string,
    name: string,
    sha: string,
  ): Promise<BranchHead> {
    return gitData.createBranchAt(await this.octo(repo), repo, name, sha);
  }

  async resetBranch(
    repo: string,
    name: string,
    sha: string,
    guard: ResetGuard = {},
  ): Promise<BranchHead> {
    return gitData.resetBranch(await this.octo(repo), repo, name, {
      sha,
      ...guard,
    });
  }

  async commitChanges(
    repo: string,
    branch: string,
    draft: GitCommitDraft,
  ): Promise<{ sha: string }> {
    return gitData.commitChanges(await this.octo(repo), repo, branch, draft);
  }

  async compareRefs(
    repo: string,
    base: string,
    head: string,
    options?: { commits?: boolean },
  ): Promise<RefComparison> {
    return gitReads.compareRefs(await this.octo(repo), repo, {
      base,
      head,
      ...options,
    });
  }

  async commitInfo(repo: string, sha: string): Promise<CommitInfo> {
    return gitReads.commitInfo(await this.octo(repo), repo, sha);
  }

  async commitFiles(repo: string, sha: string): Promise<ChangedFile[]> {
    return gitReads.commitFiles(await this.octo(repo), repo, sha);
  }

  async checksOf(repo: string, ref: string): Promise<CommitChecks> {
    return gitReads.checksOf(await this.octo(repo), repo, ref);
  }

  async ciConclusion(repo: string, ref: string): Promise<CiConclusion> {
    return pullsReviewReads.ciConclusion(await this.octo(repo), repo, ref);
  }

  // ── PullRequestsPort: writes ─────────────────────────────────────────

  async comment(repo: string, number: number, body: string): Promise<void> {
    await pullsWrite.comment(await this.octo(repo), repo, number, body);
  }

  async review(
    repo: string,
    number: number,
    body: string,
    event: PRReviewEvent,
  ): Promise<void> {
    return pullsWrite.review(await this.octo(repo), repo, number, {
      body,
      event,
    });
  }

  async createReview(
    repo: string,
    number: number,
    input: CreateReviewInput,
  ): Promise<void> {
    return pullsWrite.createReview(await this.octo(repo), repo, number, input);
  }

  async replyToReviewComment(
    repo: string,
    number: number,
    commentId: number,
    body: string,
  ): Promise<void> {
    return pullsWrite.replyToReviewComment(
      await this.octo(repo),
      repo,
      number,
      {
        commentId,
        body,
      },
    );
  }

  async addLabel(repo: string, number: number, label: string): Promise<void> {
    return pullsWrite.addLabel(await this.octo(repo), repo, number, label);
  }

  async merge(
    repo: string,
    number: number,
    method: MergeMethod = "squash",
  ): Promise<void> {
    return pullsWrite.merge(await this.octo(repo), repo, number, method);
  }

  async enablePullRequestAutoMerge(
    prId: string,
    mergeMethod?: MergeMethod,
    repo?: string,
  ): Promise<void> {
    return pullsWrite.enablePullRequestAutoMerge(
      await this.octo(repo),
      prId,
      mergeMethod,
    );
  }

  // eslint-disable-next-line re-lint/no-negative-names
  async disablePullRequestAutoMerge(
    prId: string,
    repo?: string,
  ): Promise<void> {
    return pullsWrite.disablePullRequestAutoMerge(await this.octo(repo), prId);
  }

  async open(repo: string, branch: string, draft: PullDraft): Promise<PullRef> {
    return pullsWrite.open(await this.octo(repo), repo, branch, draft);
  }

  async update(
    repo: string,
    number: number,
    fields: PullEdit,
  ): Promise<PullRef> {
    return pullsWrite.update(await this.octo(repo), repo, number, fields);
  }

  async markReady(repo: string, number: number): Promise<void> {
    return pullsWrite.markReady(await this.octo(repo), repo, number);
  }

  async close(repo: string, number: number): Promise<void> {
    return pullsWrite.close(await this.octo(repo), repo, number);
  }

  async resolveReviewThread(threadId: string, repo?: string): Promise<void> {
    return pullsWrite.resolveReviewThread(await this.octo(repo), threadId);
  }

  // ── auth ────────────────────────────────────────────────────────────

  /** GitHub App installation token for the git-auth helper's clone/push credential; not on GitHubPort — consumers depend on the structural shape, keeping the Project facade token-free. Always FRESH (octokit caches tokens up to 59 minutes, so a cached one can die mid-run) and, given a repo, scoped to that one repo. Given `permissions`, the token carries only those, not every permission the App holds. */
  async getInstallationToken(
    repo?: string,
    permissions?: Record<string, "read" | "write">,
    repoId?: number,
  ): Promise<string> {
    return (
      await this.getInstallationTokenWithExpiry(repo, permissions, repoId)
    ).token;
  }

  /** `getInstallationToken` together with the expiry GitHub reports, so the token can be stored until it expires. */
  async getInstallationTokenWithExpiry(
    repo?: string,
    permissions?: Record<string, string>,
    repoId?: number,
  ): Promise<{ token: string; expiresAt: Date }> {
    const client = await this.octoWithInstallation(repo);
    const auth = await mintInstallationAuth(client, repo, permissions, repoId);

    enforceTrue(
      auth.token?.trim(),
      Error,
      `GitHub minted an empty installation token for ${repo ?? "the default installation"}; check GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY and GITHUB_APP_INSTALLATION_ID`,
    );

    return { token: auth.token as string, expiresAt: new Date(auth.expiresAt) };
  }

  /** The permission (`admin`, `maintain`, `write`, `triage`, `read` or `none`) GitHub reports, as the App, for the user with this numeric id on the repository; `none` when the user no longer exists or is no collaborator. */
  async permissionOfUserId(repo: string, userId: number): Promise<string> {
    const ok = await this.octo(repo);

    try {
      const account = { account_id: userId };
      const user = await ok.request("GET /user/{account_id}", account);

      return await this.permissionOfLogin(repo, user.data.login);
    } catch (error) {
      if ((error as { status?: number }).status === 404) {
        return "none";
      }
      throw error;
    }
  }

  /** The numeric id and full name GitHub gives, as the App, for the repository's name. */
  async repoNamedOnGithub(
    repo: string,
  ): Promise<{ id: number; fullName: string }> {
    return repoNamedOnGithub(await this.octo(repo), repo);
  }

  /** The installation of the App that holds the repository, null when none does. */
  async installationOfRepo(
    repo: string,
  ): Promise<{ id: string; suspended: boolean } | null> {
    return installationOfRepo(await this.octo(repo), repo);
  }

  /** Whether the login is an active member of the org team, one read with the installation of the repo's owner; a 404 (no member, or no such team) is false. */
  async isTeamMember(
    repo: string,
    teamSlug: string,
    login: string,
  ): Promise<boolean> {
    const ok = await this.octo(repo);

    try {
      const membership = await ok.request(
        "GET /orgs/{org}/teams/{team_slug}/memberships/{username}",
        { org: repo.split("/")[0] ?? "", team_slug: teamSlug, username: login },
      );

      return membership.data.state === "active";
    } catch (error) {
      if ((error as { status?: number }).status === 404) {
        return false;
      }
      throw error;
    }
  }

  /** The permission GitHub reports, as the App, for the user with this login on the repository; `none` when they are no collaborator. */
  async permissionOfLogin(repo: string, login: string): Promise<string> {
    const ok = await this.octo(repo);
    const [owner, name] = repo.split("/");

    try {
      const level = await ok.request(
        "GET /repos/{owner}/{repo}/collaborators/{username}/permission",
        { owner, repo: name, username: login },
      );

      return level.data.permission;
    } catch (error) {
      if ((error as { status?: number }).status === 404) {
        return "none";
      }
      throw error;
    }
  }

  /** The GitHub numeric user id behind a login (`<slug>[bot]` for an App's bot user), read with the client of the repository's installation. */
  async userIdOfLogin(repo: string, login: string): Promise<number> {
    const ok = await this.octo(repo);
    const user = await ok.request("GET /users/{username}", { username: login });

    return Number(user.data.id);
  }

  /** The client for the installation of the repo's owner (the env installation when none is recorded or no repo is given), one per installation and owner. */
  private async octo(
    repo: string | undefined = this.defaultRepo,
  ): Promise<Octokit> {
    return (await this.octoWithInstallation(repo)).ok;
  }

  private async octoWithInstallation(
    repo: string | undefined = this.defaultRepo,
  ): Promise<{ ok: Octokit; installationId: string | undefined }> {
    const installationId = await installationIdFor(
      this.installations,
      repo,
      this.env,
    );

    return {
      ok: await this.clientOf(installationId, repo?.split("/")[0]),
      installationId: installationId ?? this.env.GITHUB_APP_INSTALLATION_ID,
    };
  }

  private clientOf(
    installationId: string | undefined,
    owner: string | undefined,
  ): Promise<Octokit> {
    const key = clientCacheKey(installationId, owner);
    let client = this.clients.get(key);

    if (!client) {
      client = buildOctokit(this.env, { owner }, installationId);
      this.clients.set(key, client);
      client.catch(() => this.clients.delete(key));
    }

    return client;
  }
}

interface InstallationClient {
  readonly ok: Octokit;
  readonly installationId: string | undefined;
}

function mintInstallationAuth(
  client: InstallationClient,
  repo: string | undefined,
  permissions: Record<string, string> | undefined,
  repoId: number | undefined,
): Promise<{ token?: string; expiresAt: string }> {
  const scope = scopeOf(repo, repoId);

  return inTurn(mintKey(client.installationId, scope, permissions), () =>
    client.ok.auth({
      type: "installation",
      refresh: true,
      ...scope,
      ...(permissions
        ? { permissions: permissions as Record<string, "read" | "write"> }
        : {}),
    }),
  ) as Promise<{ token?: string; expiresAt: string }>;
}

/** The one repository an installation token names: by numeric id when known, else by name. */
function scopeOf(
  repo: string | undefined,
  repoId: number | undefined,
): Record<string, unknown> {
  if (repoId !== undefined) {
    return { repositoryIds: [repoId] };
  }

  return repo ? { repositoryNames: [repo.split("/")[1]] } : {};
}

/** The key of a mint's turn: the installation, the scope sent to `@octokit/auth-app` and the permissions, which is what the library shares an in-flight request on. */
function mintKey(
  installationId: string | undefined,
  scope: Record<string, unknown>,
  permissions: Record<string, string> | undefined,
): string {
  return JSON.stringify([
    normalizedInstallationId(installationId),
    scope,
    Object.entries(permissions ?? {}).sort(),
  ]);
}

function normalizedInstallationId(installationId: string | undefined): string {
  const trimmed = installationId?.trim();

  if (!trimmed) {
    return "";
  }
  const numeric = Number(trimmed);

  return Number.isFinite(numeric) ? String(numeric) : trimmed;
}

interface MintQueue {
  tail: Promise<void>;
  depth: number;
}

interface WaitGate {
  readonly expired: boolean;
  readonly promise: Promise<never>;
  readonly cancel: () => void;
}

const mintTurns = new Map<string, MintQueue>();

/** Runs mints of one key one after another (bounded in depth and wait time so bursts stay under the floor's 20s timeout) because `@octokit/auth-app` shares one in-flight promise across overlapping identical requests regardless of `refresh`. */
async function inTurn<T>(key: string, mint: () => Promise<T>): Promise<T> {
  const queue = mintTurns.get(key) ?? { tail: Promise.resolve(), depth: 0 };

  enforceTrue(
    queue.depth < MINT_QUEUE_LIMIT,
    Error,
    `GitHub installation token mint queue full (${MINT_QUEUE_LIMIT} pending)`,
  );
  queue.depth += 1;
  mintTurns.set(key, queue);

  const waitGate = createWaitGate(MINT_WAIT_LIMIT_MS);
  const turn = queue.tail.then(() =>
    runWhenActive(waitGate.cancel, () => waitGate.expired, mint),
  );

  queue.tail = settleQueueTurn(key, queue, turn);

  return Promise.race([turn, waitGate.promise]);
}

function createWaitGate(maxWaitMs: number): WaitGate {
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(mintWaitExpired(maxWaitMs));
    }, maxWaitMs);
    timer.unref();
  });

  return {
    get expired() {
      return expired;
    },
    promise,
    cancel: () => clearTimeout(timer),
  };
}

function mintWaitExpired(maxWaitMs: number): Error {
  return new Error(
    `Timed out after ${maxWaitMs}ms waiting for GitHub installation token mint turn`,
  );
}

function runWhenActive<T>(
  cancelWait: () => void,
  hasExpired: () => boolean,
  mint: () => Promise<T>,
): Promise<T> {
  cancelWait();

  if (hasExpired()) {
    return Promise.reject(
      new Error("GitHub installation token mint wait expired"),
    );
  }

  return mint();
}

function settleQueueTurn(
  key: string,
  queue: MintQueue,
  turn: Promise<unknown>,
): Promise<void> {
  return turn.then(
    () => releaseQueueTurn(key, queue),
    () => releaseQueueTurn(key, queue),
  );
}

function releaseQueueTurn(key: string, queue: MintQueue): void {
  queue.depth -= 1;

  if (queue.depth === 0 && mintTurns.get(key) === queue) {
    mintTurns.delete(key);
  }
}

function clientCacheKey(
  installationId: string | undefined,
  owner: string | undefined,
): string {
  return `${installationId ?? ""}:${owner?.toLowerCase() ?? ""}`;
}
