// Cuts a branch from its base, for PlatformGitHub: the create, and what to do when GitHub refuses it.
import type { Octokit } from "octokit";
import { split } from "./platform-github-support.js";
import type { GitApi } from "./platform-github-api.js";

export async function createBranch(
  ok: Octokit,
  repo: string,
  branch: string,
  base = "main",
): Promise<void> {
  const { git } = ok.rest;
  const sha = await branchHeadSha(git, repo, base);
  const create = refCreator(git, repo, branch, sha);

  try {
    await create();
  } catch (err) {
    await deleteConflictingRef(git, repo, branch, err);
    await create();
  }
}

/** The commit a branch points at; a new branch forks from its base's. */
export async function branchHeadSha(
  git: GitApi,
  repo: string,
  base: string,
): Promise<string> {
  const [owner, name] = split(repo);
  const { data: ref } = await git.getRef({
    owner,
    repo: name,
    ref: `heads/${base}`,
  });

  return ref.object.sha;
}

/** A thunk that creates `branch` at `sha`, so the same create can be retried after a conflicting ref is cleared. */
function refCreator(
  git: GitApi,
  repo: string,
  branch: string,
  sha: string,
): () => Promise<unknown> {
  const [owner, name] = split(repo);

  return () =>
    git.createRef({
      owner,
      repo: name,
      ref: `refs/heads/${branch}`,
      sha,
    });
}

/** A 422 that says the reference exists means the branch is already there. A retry of the same task must start from base again, so the old ref is deleted rather than reused — resuming on top of a half-finished attempt is how a run inherits work it never did. Any other refusal of the create is rethrown as it is: GitHub answers 422 for other reasons too, and on 2026-12-01 deleting after such a one hid the reason behind "Reference does not exist". */
async function deleteConflictingRef(
  git: GitApi,
  repo: string,
  branch: string,
  err: unknown,
): Promise<void> {
  if (!refused(err, 422, /already exists/i)) {
    throw err;
  }
  const [owner, name] = split(repo);

  await git
    .deleteRef({ owner, repo: name, ref: `heads/${branch}` })
    .catch((gone: unknown) => {
      if (!referenceGone(gone)) {
        throw gone;
      }
    });
}

/** The delete found no such reference: nothing is in the way any more, so the create is tried once again. */
function referenceGone(err: unknown): boolean {
  return refused(err, 404) || refused(err, 422, /does not exist/i);
}

function refused(err: unknown, status: number, message?: RegExp): boolean {
  const answer = err as { status?: number; message?: string } | null;

  return (
    answer?.status === status &&
    (message === undefined || message.test(answer.message ?? ""))
  );
}
