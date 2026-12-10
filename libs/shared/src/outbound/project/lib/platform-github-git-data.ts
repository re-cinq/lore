import type { Octokit } from "octokit";
import { enforceTrue } from "../../../lib/enforce.js";
import type { BranchHead, GitChange, GitCommitDraft } from "./git-writes.js";
import { split } from "./platform-github-support.js";

/** Branch create, reset and multi-file commit through the git data API for PlatformGitHub. */

interface TreeEntry {
  path: string;
  mode: "100644" | "100755" | "120000" | "160000";
  type: "blob" | "commit";
  sha: string | null;
}

const UNPROCESSABLE = 422;

type Target = { owner: string; repo: string };

export async function createBranchAt(
  ok: Octokit,
  repo: string,
  name: string,
  sha: string,
): Promise<BranchHead> {
  const { git } = ok.rest;

  await git
    .createRef({ ...repoTarget(repo), ref: `refs/heads/${name}`, sha })
    .catch(conflictOn422);

  return { name, sha };
}

export async function resetBranch(
  ok: Octokit,
  repo: string,
  name: string,
  { sha, expectedSha }: { sha: string; expectedSha?: string },
): Promise<BranchHead> {
  const { git } = ok.rest;

  if (expectedSha !== undefined) {
    await headOf(ok, repo, name, expectedSha);
  }

  await git.updateRef({
    ...repoTarget(repo),
    ref: `heads/${name}`,
    sha,
    force: true,
  });

  return { name, sha };
}

export async function commitChanges(
  ok: Octokit,
  repo: string,
  branch: string,
  draft: GitCommitDraft,
): Promise<{ sha: string }> {
  const target = repoTarget(repo);
  const head = await headOf(ok, repo, branch, draft.expectedHeadSha);
  const sha = await createCommitOn(ok, target, head, draft);
  const { git } = ok.rest;

  await git
    .updateRef({ ...target, ref: `heads/${branch}`, sha, force: false })
    .catch(conflictOn422);

  return { sha };
}

async function createCommitOn(
  ok: Octokit,
  target: Target,
  head: string,
  draft: GitCommitDraft,
): Promise<string> {
  const { git } = ok.rest;
  const tree = await treeOf(ok, target, head, draft.changes);
  const { data: commit } = await git.createCommit({
    ...target,
    message: draft.message,
    tree,
    parents: [head],
  });

  return commit.sha;
}

async function treeOf(
  ok: Octokit,
  target: Target,
  head: string,
  changes: GitChange[],
): Promise<string> {
  const { git } = ok.rest;
  const { data: parent } = await git.getCommit({ ...target, commit_sha: head });
  const tree = await Promise.all(
    changes.map((change) => treeEntryOf(ok, target, change)),
  );
  const { data: created } = await git.createTree({
    ...target,
    base_tree: parent.tree.sha,
    tree,
  });

  return created.sha;
}

async function headOf(
  ok: Octokit,
  repo: string,
  branch: string,
  expectedSha?: string,
): Promise<string> {
  const { git } = ok.rest;
  const { data: ref } = await git.getRef({
    ...repoTarget(repo),
    ref: `heads/${branch}`,
  });
  const head = ref.object.sha;

  enforceTrue(
    expectedSha === undefined || expectedSha === head,
    conflict,
    `the branch ${branch} ends at ${head}, not at ${expectedSha}`,
  );

  return head;
}

async function treeEntryOf(
  ok: Octokit,
  target: Target,
  change: GitChange,
): Promise<TreeEntry> {
  if ("delete" in change) {
    return { path: change.path, mode: "100644", type: "blob", sha: null };
  }

  if (change.mode === "160000") {
    const { path, mode, sha } = change;

    return { path, mode, type: "commit", sha };
  }

  const sha = await blobOf(ok, target, change);

  return { path: change.path, mode: change.mode, type: "blob", sha };
}

async function blobOf(
  ok: Octokit,
  target: Target,
  change: { text: string } | { base64: string },
): Promise<string> {
  const { git } = ok.rest;
  const { data: blob } = await git.createBlob({
    ...target,
    ...("text" in change
      ? { content: change.text, encoding: "utf-8" }
      : { content: change.base64, encoding: "base64" }),
  });

  return blob.sha;
}

function repoTarget(repo: string): { owner: string; repo: string } {
  const [owner, name] = split(repo);

  return { owner, repo: name };
}

function conflict(message: string): Error {
  return Object.assign(new Error(message), { status: 409 });
}

function conflictOn422(err: unknown): never {
  enforceTrue(
    (err as { status?: number }).status !== UNPROCESSABLE,
    conflict,
    (err as Error).message,
  );

  throw err;
}
