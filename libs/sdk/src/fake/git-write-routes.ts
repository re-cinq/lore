// The fake Lore's git writes: branches, commits and pull requests changed in the repository's seeded git state, so the git reads answer them.

import { enforceTrue } from "../lore-error.js";
import { pullView } from "./git-routes.js";
import {
  SeedGit,
  type GitCommitSeed,
  type GitPullSeed,
  type GitSeed,
} from "./git-seed.js";
import { refuse } from "./refusal.js";
import { REPO, repoOf, route, type Call } from "./route.js";

interface PullDraft {
  branch: string;
  title: string;
  body: string;
  base?: string;
  draft?: boolean;
  labels?: string[];
}

interface PullEdit {
  title?: string;
  body?: string;
  base?: string;
  state?: "open" | "closed";
}

type Change =
  | { path: string; delete: true }
  | { path: string; mode: string; text: string }
  | { path: string; mode: string; base64: string }
  | { path: string; mode: "160000"; sha: string };

interface Tree {
  files: Record<string, string>;
  touched: { filename: string; status: string }[];
}

const HEX_PARTS = 5;
const HASH_BASE = 31;
const HEX_WIDTH = 8;

function writableGit(call: Call): GitSeed {
  const repo = repoOf(call);

  repo.git ??= SeedGit.parse({});

  return repo.git;
}

function enforceHead(git: GitSeed, branch: string, expected?: string) {
  const head = git.branches[branch];

  enforceTrue(
    branch in git.branches,
    refuse(404),
    `branch ${branch} not found`,
  );
  enforceTrue(
    expected === undefined || expected === head,
    refuse(409),
    `the branch ${branch} ends at ${head}, not at ${expected}`,
  );
}

function keepBackupTag(git: GitSeed, tag?: string, sha?: string) {
  if (tag === undefined) {
    return;
  }
  enforceTrue(!(tag in git.tags), refuse(409), `the tag ${tag} exists`);
  git.tags[tag] = sha as string;
}

function forbidDefault(git: GitSeed, branch: string, reason: string) {
  enforceTrue(branch !== git.defaultBranch, refuse(403), reason);
}

function commitTo(
  call: Call,
  branch: string,
  changes: Change[],
  message: string,
) {
  const git = writableGit(call);
  const tree: Tree = { files: { ...git.files[branch] }, touched: [] };

  changes.forEach((change) => applyChange(tree, change));

  const sha = shaFor(call, `${branch}:${message}`);

  recordCommit(git, branch, {
    sha,
    message,
    date: call.state.now(),
    parents: branch in git.branches ? [git.branches[branch]] : [],
    files: tree.touched,
  });
  git.files[branch] = tree.files;

  return { sha };
}

function recordCommit(git: GitSeed, branch: string, commit: GitCommitSeed) {
  git.branches[branch] = commit.sha;
  git.commits[branch] = [commit, ...(git.commits[branch] ?? [])];
}

function applyChange(tree: Tree, change: Change) {
  if ("delete" in change) {
    return removeFile(tree, change.path);
  }

  if ("text" in change) {
    return writeFile(tree, change.path, change.text);
  }

  if ("base64" in change) {
    return writeFile(tree, change.path, atob(change.base64));
  }

  return writeFile(tree, change.path, undefined);
}

function removeFile(tree: Tree, path: string) {
  delete tree.files[path];
  tree.touched.push({ filename: path, status: "removed" });
}

function writeFile(tree: Tree, path: string, text: string | undefined) {
  const status = path in tree.files ? "modified" : "added";

  if (text !== undefined) {
    tree.files[path] = text;
  }

  tree.touched.push({ filename: path, status });
}

function shaFor(call: Call, seed: string): string {
  const id = call.state.nextId("commit");

  return Array.from({ length: HEX_PARTS }, (_, part) =>
    hashOf(`${part}:${id}:${seed}`),
  ).join("");
}

function hashOf(text: string): string {
  const hash = [...text].reduce(
    (sum, char) => (sum * HASH_BASE + char.charCodeAt(0)) >>> 0,
    7,
  );

  return hash.toString(16).padStart(HEX_WIDTH, "0");
}

function openPull(call: Call, draft: PullDraft) {
  const git = writableGit(call);
  const pull: GitPullSeed = {
    number: Math.max(0, ...git.pulls.map(({ number }) => number)) + 1,
    title: draft.title,
    state: "open",
    branch: draft.branch,
    baseBranch: draft.base ?? git.defaultBranch,
    headSha: git.branches[draft.branch] ?? null,
    draft: draft.draft ?? false,
    author: call.state.login,
    body: draft.body,
    createdAt: call.state.now(),
    mergedAt: null,
    closedAt: null,
    labels: draft.labels ?? [],
  };

  git.pulls.push(pull);

  return pullView(call, pull);
}

function editPull(call: Call, edit: PullEdit) {
  const pull = pullNumbered(call);

  Object.assign(pull, {
    title: edit.title ?? pull.title,
    body: edit.body ?? pull.body,
    baseBranch: edit.base ?? pull.baseBranch,
    ...stateChange(call, edit.state),
  });

  return pullView(call, pull);
}

function pullNumbered(call: Call): GitPullSeed {
  const number = Number(call.params.number);
  const pull = writableGit(call).pulls.find((one) => one.number === number);

  enforceTrue(pull, refuse(404), `pull request ${number} not found`);

  return pull as GitPullSeed;
}

function stateChange(call: Call, state: PullEdit["state"]) {
  if (state === undefined) {
    return {};
  }

  return { state, closedAt: state === "closed" ? call.state.now() : null };
}

export const gitWriteRoutes = [
  route("post", `${REPO}/git/branches`, (call) => {
    const { name, sha } = call.body;
    const git = writableGit(call);

    enforceTrue(!(name in git.branches), refuse(409), `branch ${name} exists`);
    git.branches[name] = sha;

    return { name, sha };
  }),
  route("put", `${REPO}/git/branch`, (call) => {
    const { name, sha, expectedSha, backupTag } = call.body;
    const git = writableGit(call);

    enforceTrue(
      backupTag === undefined || expectedSha !== undefined,
      refuse(400),
      "backupTag needs expectedSha",
    );
    forbidDefault(git, name, "the default branch cannot be reset");
    enforceHead(git, name, expectedSha);
    keepBackupTag(git, backupTag, expectedSha);
    git.branches[name] = sha;

    return { name, sha };
  }),
  route("post", `${REPO}/git/commits`, (call) => {
    const { branch, message, changes, expectedHeadSha } = call.body;
    const git = writableGit(call);

    forbidDefault(git, branch, "the default branch takes no commit");
    enforceHead(git, branch, expectedHeadSha);

    return commitTo(call, branch, changes, message);
  }),
  route("post", `${REPO}/git/pulls`, (call) => openPull(call, call.body)),
  route("patch", `${REPO}/git/pulls/{number}`, (call) =>
    editPull(call, call.body),
  ),
];
