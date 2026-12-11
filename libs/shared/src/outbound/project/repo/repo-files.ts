import type { PullRef } from "../pulls/pull-requests-port.js";
import type {
  BranchHistoryOptions,
  CheckRunInput,
  CodeMatch,
  CommitDetail,
  CreateBranchOptions,
  GitHubPort,
  TrackerActivityOptions,
} from "../lib/github-port.js";
import type {
  ChangedFile,
  CommitInfo,
  RefComparison,
  RepositoryFacts,
} from "../lib/git-reads.js";
import type {
  BranchHead,
  GitCommitDraft,
  ResetGuard,
} from "../lib/git-writes.js";
import type { TrackedEntry } from "../../../domain/github-entries.js";
import type { ReleaseEntry, TagEntry } from "../../../domain/github-entries.js";

/** GitHub file access via API (no clone required); use Workspace for bulk edits. */
export class RepoFiles {
  constructor(
    private readonly repo: string,
    private readonly github: GitHubPort,
  ) {}

  isConfigured(): boolean {
    return this.github.isConfigured();
  }

  read(path: string, ref?: string): Promise<string | null> {
    return this.github.getFileContent(this.repo, path, ref);
  }

  /** The file at `ref`, null only when the repo has none there; a failed read throws, and so does an adapter that cannot tell the two apart. */
  readStrict(path: string, ref: string): Promise<string | null> {
    const strict = this.github.getFileContentStrict?.bind(this.github);

    return strict
      ? strict(this.repo, path, ref)
      : Promise.reject(
          new Error(
            `${this.github.name} cannot tell a missing file from a failed read`,
          ),
        );
  }

  list(path: string): Promise<string[]> {
    return this.github.listDirectory(this.repo, path);
  }

  tree(ref?: string): Promise<string[]> {
    return this.github.listTree(this.repo, ref);
  }

  branchHistory(
    branch: string,
    opts: BranchHistoryOptions,
  ): Promise<CommitDetail[]> {
    return this.github.listBranchHistory(this.repo, branch, opts);
  }

  trackerActivity(opts: TrackerActivityOptions): Promise<TrackedEntry[]> {
    return this.github.listTrackerActivity(this.repo, opts);
  }

  releases(): Promise<ReleaseEntry[]> {
    return this.github.listReleases(this.repo);
  }

  tags(): Promise<TagEntry[]> {
    return this.github.listTags(this.repo);
  }

  defaultBranch(): Promise<string> {
    return this.github.getDefaultBranch(this.repo);
  }

  repository(): Promise<RepositoryFacts> {
    return this.github.repository(this.repo);
  }

  compare(
    base: string,
    head: string,
    options?: { commits?: boolean },
  ): Promise<RefComparison> {
    return this.github.compareRefs(this.repo, base, head, options);
  }

  commitInfo(sha: string): Promise<CommitInfo> {
    return this.github.commitInfo(this.repo, sha);
  }

  commitFiles(sha: string): Promise<ChangedFile[]> {
    return this.github.commitFiles(this.repo, sha);
  }

  createBranchAt(name: string, sha: string): Promise<BranchHead> {
    return this.github.createBranchAt(this.repo, name, sha);
  }

  resetBranch(
    name: string,
    sha: string,
    guard?: ResetGuard,
  ): Promise<BranchHead> {
    return this.github.resetBranch(this.repo, name, sha, guard);
  }

  commitChanges(
    branch: string,
    draft: GitCommitDraft,
  ): Promise<{ sha: string }> {
    return this.github.commitChanges(this.repo, branch, draft);
  }

  headSha(branch: string): Promise<string> {
    return this.github.branchHeadSha(this.repo, branch);
  }

  /** The login's newest commit email here; null when unknown, including on an adapter that cannot say. */
  async commitEmailOf(login: string): Promise<string | null> {
    return (await this.github.commitEmailOf?.(this.repo, login)) ?? null;
  }

  /** True/false when adapter answers; undefined means "don't modify branch". */
  branchExists(branch: string): Promise<boolean> | undefined {
    return this.github.branchExists?.(this.repo, branch);
  }

  branchMerged(branch: string): Promise<boolean | undefined> {
    return (
      this.github.branchMerged?.(this.repo, branch) ??
      Promise.resolve(undefined)
    );
  }

  branchBehindBy(branch: string): Promise<number | undefined> {
    return (
      this.github.branchBehindBy?.(this.repo, branch) ??
      Promise.resolve(undefined)
    );
  }

  createBranch(
    branch: string,
    base?: string,
    options?: CreateBranchOptions,
  ): Promise<void> {
    return this.github.createBranch(this.repo, branch, base, options);
  }

  /** Deletes the branch; rejects on an adapter that cannot, so a caller never takes a branch it could not delete for gone. */
  deleteBranch(branch: string): Promise<void> {
    return (
      this.github.deleteBranch?.(this.repo, branch) ??
      Promise.reject(new Error(`${this.github.name} cannot delete a branch`))
    );
  }

  commitFile(
    branch: string,
    path: string,
    content: string,
    message: string,
  ): Promise<void> {
    return this.github.commitFile(this.repo, branch, {
      path,
      content,
      message,
    });
  }

  /** Deletes one file from the branch in its own commit; false when it has none, or the adapter cannot. */
  deleteFile(branch: string, path: string, message: string): Promise<boolean> {
    return (
      this.github.deleteFile?.(this.repo, branch, { path, message }) ??
      NOTHING_DELETED
    );
  }

  /** The files holding `term` with the fragment that matched; none when the adapter cannot search. */
  async search(term: string): Promise<CodeMatch[]> {
    return (await this.github.searchCode?.(this.repo, term)) ?? [];
  }

  /** The merged pull requests that touched `path`; none when the adapter cannot say. */
  async mergedPullsTouching(path: string): Promise<PullRef[]> {
    return (await this.github.mergedPullsTouching?.(this.repo, path)) ?? [];
  }

  upsertCheckRun(input: CheckRunInput): Promise<void> {
    return this.github.upsertCheckRun(this.repo, input);
  }
}

const NOTHING_DELETED = (async () => false)();
