// Cuts a branch from its base, for PlatformGitHub: the create, and what to do when GitHub refuses it.
import type { Octokit } from "octokit";
import { enforceTrue } from "../../../lib/enforce.js";
import { split } from "./platform-github-support.js";
import type { GitApi } from "./platform-github-api.js";
import { BranchExistsError, BranchMovedError } from "./github-port.js";

export async function createBranch(
  ok: Octokit,
  repo: string,
  branch: string,
  base: BranchBase = "main",
): Promise<void> {
  const { git } = ok.rest;
  const sha = await baseSha(git, repo, base);
  const create = refCreator(git, repo, branch, sha);

  try {
    await create();
  } catch (err) {
    await deleteConflictingRef(git, repo, branch, err);
    await create();
  }
}

/** Creates the branch only where none of that name exists: a create GitHub refuses because the reference already exists is answered with a `BranchExistsError` and nothing is deleted, for a caller that has not proven the branch its own. */
export async function createNewBranch(
  ok: Octokit,
  repo: string,
  branch: string,
  base: BranchBase = "main",
): Promise<void> {
  const { git } = ok.rest;
  const create = refCreator(git, repo, branch, await baseSha(git, repo, base));

  await create().catch((err: unknown) => {
    throw alreadyExists(err) ? new BranchExistsError(branch) : err;
  });
}

function alreadyExists(err: unknown): boolean {
  return refused(err, 422, /already exists/i);
}

/** Cuts the branch again from its base like `createBranch`, but deletes one that exists only while it still ends at `head`: its head is read again after GitHub refused the create and immediately before the delete, and a branch that ends elsewhere is kept and answered with a `BranchMovedError`. GitHub deletes a reference on no condition, so a push that lands between that read and the delete is still lost. */
export async function recreateBranchAt(
  ok: Octokit,
  repo: string,
  cut: { branch: string; base: BranchBase; head: string },
): Promise<void> {
  const { git } = ok.rest;
  const { branch, base, head } = cut;
  const create = refCreator(git, repo, branch, await baseSha(git, repo, base));

  try {
    await create();
  } catch (err) {
    await deleteIfAt(git, { repo, branch, head }, err);
    await create();
  }
}

/** Deletes the branch the refused create met, when the refusal says it exists and it still ends at `head`. */
async function deleteIfAt(
  git: GitApi,
  at: { repo: string; branch: string; head: string },
  err: unknown,
): Promise<void> {
  if (!alreadyExists(err)) {
    throw err;
  }
  enforceTrue(
    (await branchHeadSha(git, at.repo, at.branch)) === at.head,
    BranchMovedError,
    at.branch,
  );
  await deleteConflictingRef(git, at.repo, at.branch, err);
}

/** Where a branch is cut from: a branch name, whose head of the moment is read, or the commit itself, for a caller that decided from that commit and must not cut from a later one. */
export type BranchBase = string | { sha: string };

function baseSha(git: GitApi, repo: string, base: BranchBase): Promise<string> {
  return typeof base === "string"
    ? branchHeadSha(git, repo, base)
    : Promise.resolve(base.sha);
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
  if (!alreadyExists(err)) {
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

/** Deletes the branch, for a caller that created it and gives it up; one that is already gone is no failure. */
export async function deleteBranch(
  ok: Octokit,
  repo: string,
  branch: string,
): Promise<void> {
  const [owner, name] = split(repo);
  const { git } = ok.rest;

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
