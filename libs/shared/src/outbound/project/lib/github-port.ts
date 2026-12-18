import type { IssueComment, PullRef } from "../pulls/pull-requests-port.js";
import type { TrackedEntry } from "../../../domain/github-entries.js";
import type { ReleaseEntry, TagEntry } from "../../../domain/github-entries.js";
import type { IssueRef, IssueState } from "../../../domain/issue-ref.js";
import type { RepoHook } from "../../../domain/webhook-status.js";
import type {
  ChangedFile,
  CommitInfo,
  RefComparison,
  RepositoryFacts,
} from "./git-reads.js";
import type { BranchHead, GitCommitDraft, ResetGuard } from "./git-writes.js";

export type {
  BranchHead,
  GitChange,
  GitCommitDraft,
  ResetGuard,
} from "./git-writes.js";
export type { ChangedFile, CommitInfo, RefComparison, RepositoryFacts };
/** GitHub port: structural subset of agent's CodePlatform. */

export type { IssueRef, IssueState };

export type CloseReason = "completed" | "not_planned";

/** What an issue update rewrites; a field left out stays as it is. */
export interface LinkedPullRequest {
  number: number;
  title: string;
  state: "open" | "closed";
  merged: boolean;
  url: string;
}

export interface IssueEdit {
  title?: string;
  body?: string;
  labels?: string[];
  state?: "open" | "closed";
}

/** The comment GitHub made from a post. */
export interface PostedComment {
  id: number;
  url: string;
}

/** One issue comment with who wrote it. */
export interface IssueCommentWithAuthor {
  id: number;
  author: { login: string; id: number };
  body: string;
  createdAt: string;
  updatedAt: string;
}

/** One issue comment as a line start reads it to take its author as the starter. */
export interface IssueCommentFacts {
  /** The number of the issue or pull request the comment is on. */
  issue: number;
  authorId: number | null;
  authorLogin: string | null;
  /** True when the author is an App or another bot. */
  authorIsBot: boolean;
  createdAt: string;
  /** True once anyone edited the comment after it was written. */
  edited: boolean;
  url: string;
}

export interface IssueFilter {
  state?: IssueState | "all";
  labels?: string[];
  /** GitHub login of the user who opened the issue. */
  creator?: string;
  /** ISO cutoff: only issues updated at or after it; with `state: "closed"` also only those closed at or after it. */
  since?: string;
}

/** One event from an issue's REST event history (`GET /repos/{owner}/{repo}/issues/{issue_number}/events`). */
export interface IssueEvent {
  event: string;
  label?: string;
  createdAt: string;
  /** GitHub's id of whoever caused the event; absent when GitHub names no one. */
  actorId?: number;
  /** True when that actor is an App or another bot, not a person. */
  actorIsBot?: boolean;
}

export type CheckStatus = "queued" | "in_progress" | "completed";
export type CheckConclusion = "success" | "neutral" | "failure" | "cancelled";

/** GitHub check run upsert keyed by (headSha, name). */
export interface CheckRunInput {
  headSha: string;
  name: string;
  status: CheckStatus;
  /** Required by GitHub when `status === "completed"`. */
  conclusion?: CheckConclusion;
  title: string;
  summary: string;
  detailsUrl?: string;
}

/** One file written in one commit. */
export interface FileChange {
  path: string;
  content: string;
  message: string;
}

export interface BranchHistoryOptions {
  /** The sha the walk stops at, exclusive; absent, the walk takes the newest `limit` commits. */
  until?: string;
  /** At most this many commits, the newest ones. */
  limit: number;
}

export interface TrackerActivityOptions {
  /** RFC 3339; only what was updated at or after it. Absent, everything. */
  since?: string;
  /** At most this many, the oldest updates first. */
  limit: number;
}

/** One commit as GitHub tells it: the first line of its message is the subject, the rest the body. */
export interface CommitDetail {
  sha: string;
  parents: string[];
  subject: string;
  body: string;
  author: string;
  authoredAt: string;
  /** The paths the commit added, modified, renamed or deleted. */
  files: string[];
}

/** One file a code search found, with the fragment around the match. */
export interface CodeMatch {
  path: string;
  text: string;
}

export interface GitHubPort {
  readonly name: string;
  isConfigured(): boolean;
  // reads
  listIssues(repo: string, filter?: IssueFilter): Promise<IssueRef[]>;
  getIssue(repo: string, number: number): Promise<IssueRef | null>;
  getFileContent(
    repo: string,
    path: string,
    ref?: string,
  ): Promise<string | null>;
  /** The file at `ref`, null only when GitHub has none there; throws on any other failure. An adapter without it cannot tell the two apart. */
  getFileContentStrict?(
    repo: string,
    path: string,
    ref: string,
  ): Promise<string | null>;
  listDirectory(repo: string, path: string): Promise<string[]>;
  listTree(repo: string, ref?: string): Promise<string[]>;
  getDefaultBranch(repo: string): Promise<string>;
  repository(repo: string): Promise<RepositoryFacts>;
  /** With `commits` the answer also lists the first page of commits GitHub gives (up to 100). */
  compareRefs(
    repo: string,
    base: string,
    head: string,
    options?: { commits?: boolean },
  ): Promise<RefComparison>;
  /** One commit's sha, message and parent shas; an unknown sha rejects with `status` 404. */
  commitInfo(repo: string, sha: string): Promise<CommitInfo>;
  commitFiles(repo: string, sha: string): Promise<ChangedFile[]>;
  branchHeadSha(repo: string, branch: string): Promise<string>;
  /** Deletes the branch; one that is already gone is no failure. Absent on an adapter that cannot. */
  deleteBranch?(repo: string, branch: string): Promise<void>;
  /** The author email of the login's newest commit in the repo, or null when it has none or hides its email behind GitHub's noreply address (the daily digest's Slack match). */
  commitEmailOf?(repo: string, login: string): Promise<string | null>;
  /** The newest `limit` commits of the branch above `until` (the whole branch without it), oldest-first. */
  listBranchHistory(
    repo: string,
    branch: string,
    opts: BranchHistoryOptions,
  ): Promise<CommitDetail[]>;
  /** The repo's issues and pull requests updated since `since`, oldest update first, at most `limit`: a cursor-driven walk resumes where the last one stopped. */
  listTrackerActivity(
    repo: string,
    opts: TrackerActivityOptions,
  ): Promise<TrackedEntry[]>;
  /** The repo's published releases, drafts left out. */
  listReleases(repo: string): Promise<ReleaseEntry[]>;
  /** The repository's webhooks; a client without the App's Webhooks permission is refused with GitHub's 403. */
  listHooks(repo: string): Promise<RepoHook[]>;
  /** Every tag of the repo with the commit it points to. */
  listTags(repo: string): Promise<TagEntry[]>;
  getIssueLabels(repo: string, number: number): Promise<string[]>;
  /** Numbers of the still-open issues linked as blocking this one. */
  listOpenBlockers(repo: string, number: number): Promise<number[]>;
  // issue writes
  createIssue(
    repo: string,
    title: string,
    body: string,
    labels?: string[],
  ): Promise<IssueRef>;
  /** List every label the repo defines (GitHub silently creates unknown ones). */
  listLabels(repo: string): Promise<string[]>;
  /** Ensure a set of repo labels exists (create-or-ignore-existing) — onboarding. */
  createLabels(
    repo: string,
    labels: Array<{ name: string; color?: string; description?: string }>,
  ): Promise<void>;
  /** Makes `childNumber` a native sub-issue of `parentNumber`. */
  addSubIssue(
    repo: string,
    parentNumber: number,
    childNumber: number,
  ): Promise<void>;
  updateIssue(repo: string, number: number, edit: IssueEdit): Promise<void>;
  commentOnIssue(
    repo: string,
    number: number,
    body: string,
  ): Promise<PostedComment>;
  /** Every comment of the issue, oldest first, whoever wrote it. */
  listEveryIssueComment(
    repo: string,
    number: number,
  ): Promise<IssueCommentWithAuthor[]>;
  /** The permission GitHub reports for the login on the repository; `none` when they are no collaborator. */
  permissionOfLogin(repo: string, login: string): Promise<string>;
  listIssueComments(repo: string, number: number): Promise<IssueComment[]>;
  /** Events recorded on the issue (`labeled`, `unlabeled`, `closed`, ...), oldest first. */
  listIssueEvents(repo: string, number: number): Promise<IssueEvent[]>;
  /** Pull requests that mention the issue, read from its timeline's cross-references. */
  listLinkedPullRequests(
    repo: string,
    number: number,
  ): Promise<LinkedPullRequest[]>;
  updateIssueComment(repo: string, id: number, body: string): Promise<void>;
  closeIssue(repo: string, number: number, reason?: CloseReason): Promise<void>;
  addIssueLabel(repo: string, number: number, label: string): Promise<void>;
  removeIssueLabel(repo: string, number: number, label: string): Promise<void>;
  // API writes (no clone) — branch + single-file commit
  /** True when branch exists (octokit only; caller must not guess). */
  branchExists?(repo: string, branch: string): Promise<boolean>;
  /** True when the branch head is already an ancestor of the base branch — every commit is on main, a resumed run can push nothing new. `undefined` when the adapter cannot say. */
  branchMerged?(repo: string, branch: string): Promise<boolean | undefined>;
  /** How many commits of the default branch the branch lacks. `undefined` when the adapter cannot say. */
  branchBehindBy?(repo: string, branch: string): Promise<number | undefined>;
  createBranch(
    repo: string,
    branch: string,
    base?: string,
    options?: CreateBranchOptions,
  ): Promise<void>;
  commitFile(repo: string, branch: string, change: FileChange): Promise<void>;
  /** Creates the branch at `sha`; a branch of that name already there rejects with an error whose `status` is 409. */
  createBranchAt(repo: string, name: string, sha: string): Promise<BranchHead>;
  /** Force-moves the branch to `sha`; with `expectedSha` only while the branch still ends there, else 409. With `backupTag` (which needs `expectedSha`) the tag is made at `expectedSha` in the same atomic update, and a tag that exists is a 409 as well. */
  resetBranch(
    repo: string,
    name: string,
    sha: string,
    guard?: ResetGuard,
  ): Promise<BranchHead>;
  /** One commit of the changes on the branch's head; a head that moved rejects with `status` 409. */
  commitChanges(
    repo: string,
    branch: string,
    draft: GitCommitDraft,
  ): Promise<{ sha: string }>;
  /** Deletes one file from the branch in its own commit; false when the branch has no such file (octokit only). */
  deleteFile?(
    repo: string,
    branch: string,
    change: Omit<FileChange, "content">,
  ): Promise<boolean>;
  /** The merged pull requests behind the newest default-branch commits that touched `path` (octokit only). */
  mergedPullsTouching?(repo: string, path: string): Promise<PullRef[]>;
  /** The default-branch files holding `term`, each with the fragment that matched (octokit only). */
  searchCode?(repo: string, term: string): Promise<CodeMatch[]>;
  /** Create or update a check run for `input.headSha`, keyed by check name. */
  upsertCheckRun(repo: string, input: CheckRunInput): Promise<void>;
}

export interface ReleaseInput {
  tag: string;
  name: string;
  body: string;
  draft?: boolean;
}

export interface ReleaseEdit {
  name?: string;
  body?: string;
}

export interface ReleaseRecord {
  id: number;
  tag: string;
  name: string;
  body: string;
  draft: boolean;
  url: string;
}

export interface GitHubReleasePort {
  createTagRef(repo: string, tag: string, sha: string): Promise<void>;
  createRelease(repo: string, input: ReleaseInput): Promise<ReleaseRecord>;
  releaseByTag(repo: string, tag: string): Promise<ReleaseRecord | null>;
  updateRelease(
    repo: string,
    id: number,
    edit: ReleaseEdit,
  ): Promise<ReleaseRecord>;
  repoVariable(repo: string, name: string): Promise<string | null>;
}

/** What `createBranch` does with a branch of that name that already exists. Absent, it is deleted and cut again from base (FR-551). With `keepExisting` nothing is deleted and the create is refused with a `BranchExistsError`, for a caller that has not proven the branch its own. With `onlyIfHead` it is deleted and cut again only while it still ends at that commit, read immediately before the delete; otherwise nothing is deleted and the create is refused with a `BranchMovedError`. */
export interface CreateBranchOptions {
  keepExisting?: boolean;
  onlyIfHead?: string;
  /** The commit to cut the branch at, in place of the head `base` has when the create runs: for a caller that read `base` at that commit and decided from it. */
  baseSha?: string;
}

/** The branch was to be cut again only while it ended at a named commit, and it ends at another. */
export class BranchMovedError extends Error {
  constructor(readonly branch: string) {
    super(`the branch ${branch} no longer ends at the expected commit`);
    this.name = "BranchMovedError";
  }
}

/** The branch was to be created without deleting an existing one, and one exists. */
export class BranchExistsError extends Error {
  constructor(readonly branch: string) {
    super(`the branch ${branch} already exists`);
    this.name = "BranchExistsError";
  }
}
