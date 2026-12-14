import type { Octokit } from "octokit";
import { enforceTrue } from "../../../lib/enforce.js";
import type {
  BranchHead,
  GitChange,
  GitCommitDraft,
  ResetGuard,
} from "./git-writes.js";
import { split } from "./platform-github-support.js";

/** Branch create, reset and multi-file commit through the git data API for PlatformGitHub. */

interface TreeEntry {
  path: string;
  mode: "100644" | "100755" | "120000" | "160000";
  type: "blob" | "commit";
  sha: string | null;
}

const UNPROCESSABLE = 422;
const NOT_FOUND = 404;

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

const NO_OBJECT = "0".repeat(40);

const UPDATE_REFS = `mutation ($input: UpdateRefsInput!) {
  updateRefs(input: $input) { clientMutationId }
}`;

export async function resetBranch(
  ok: Octokit,
  repo: string,
  name: string,
  { sha, ...guard }: { sha: string } & ResetGuard,
): Promise<BranchHead> {
  await (guard.backupTag === undefined
    ? moveBranch(ok, repo, name, { sha, expectedSha: guard.expectedSha })
    : moveBranchWithBackup(ok, repo, name, { sha, ...guard }));

  return { name, sha };
}

async function moveBranch(
  ok: Octokit,
  repo: string,
  name: string,
  { sha, expectedSha }: { sha: string; expectedSha?: string },
): Promise<void> {
  if (expectedSha !== undefined) {
    await headOf(ok, repo, name, expectedSha);
  }
  const { git } = ok.rest;

  await git.updateRef({
    ...repoTarget(repo),
    ref: `heads/${name}`,
    sha,
    force: true,
  });
}

/** One GraphQL mutation makes the tag and moves the branch only while it still ends at expectedSha; a refusal leaves no tag behind. */
async function moveBranchWithBackup(
  ok: Octokit,
  repo: string,
  name: string,
  reset: { sha: string } & ResetGuard,
): Promise<void> {
  const { repos } = ok.rest;
  const { data: facts } = await repos.get(repoTarget(repo));

  await ok
    .graphql(UPDATE_REFS, {
      input: {
        repositoryId: facts.node_id,
        refUpdates: backupRefUpdates(name, reset),
      },
    })
    .catch((err: unknown) => refusalOf(ok, repo, { name, ...reset }, err));
}

/** GitHub answers a moved branch or a taken tag with an HTTP 500 and no GraphQL errors, so the refs say whether it was a refusal. */
async function refusalOf(
  ok: Octokit,
  repo: string,
  { name, expectedSha, backupTag }: { name: string } & ResetGuard,
  err: unknown,
): Promise<never> {
  enforceTrue(!("errors" in (err as object)), conflict, (err as Error).message);
  await headOf(ok, repo, name, expectedSha);
  enforceTrue(
    !(await tagExists(ok, repo, String(backupTag))),
    conflict,
    `the tag ${backupTag} already exists`,
  );

  throw err;
}

async function tagExists(
  ok: Octokit,
  repo: string,
  tag: string,
): Promise<boolean> {
  const { git } = ok.rest;

  return git.getRef({ ...repoTarget(repo), ref: `tags/${tag}` }).then(
    () => true,
    (err: { status?: number }) => {
      if (err.status !== NOT_FOUND) {
        throw err;
      }

      return false;
    },
  );
}

function backupRefUpdates(
  name: string,
  { sha, expectedSha, backupTag }: { sha: string } & ResetGuard,
) {
  return [
    {
      name: `refs/tags/${backupTag}`,
      beforeOid: NO_OBJECT,
      afterOid: expectedSha,
    },
    {
      name: `refs/heads/${name}`,
      beforeOid: expectedSha,
      afterOid: sha,
      force: true,
    },
  ];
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
