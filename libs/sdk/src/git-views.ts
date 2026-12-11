// A repository's git reads (specs/lore-sdk): its facts, files, branches, commits, checks and pull requests, each one lore-api route.

import type { components } from "./generated/schema.js";
import type { LoreHttp } from "./lore-http.js";
import type { OperationOf, RequestOf } from "./operations.js";

type GitPull = components["schemas"]["GitPull"];
type GitCompare = components["schemas"]["GitCompare"];
type Comparison = Omit<GitCompare, "commits">;
type ComparisonWithCommits = Comparison & Required<Pick<GitCompare, "commits">>;

export interface Compare {
  (base: string, head: string): Promise<Comparison>;
  (
    base: string,
    head: string,
    options: { commits: true },
  ): Promise<ComparisonWithCommits>;
}

const REPO = "/api/repos/{owner}/{repo}";

type CommitBody = RequestOf<
  OperationOf<`${typeof REPO}/git/commits`, "post">
>["body"];
type PullDraft = RequestOf<
  OperationOf<`${typeof REPO}/git/pulls`, "post">
>["body"];
type PullEdit = RequestOf<
  OperationOf<`${typeof REPO}/git/pulls/{number}`, "patch">
>["body"];
type Commit = Omit<CommitBody, "branch">;

type PullState = "open" | "closed";
type ResetGuard = { expectedSha?: string; backupTag?: string };

interface RepoParams {
  owner: string;
  repo: string;
}

export function gitView(http: LoreHttp, params: RepoParams) {
  return {
    ...fileReads(http, params),
    ...refReads(http, params),
    ...commitReads(http, params),
    ...branchWrites(http, params),
    ...commitWrites(http, params),
    ...pullFileReads(http, params),
    pulls: { ...pullReads(http, params), ...pullWrites(http, params) },
    login: async () => {
      const { login } = await http.call(
        { method: "get", path: `${REPO}/git/login` },
        { params },
      );

      return login;
    },
  };
}

function fileReads(http: LoreHttp, params: RepoParams) {
  return {
    repository: () =>
      http.call({ method: "get", path: `${REPO}/git` }, { params }),
    file: (path: string, { ref }: { ref?: string } = {}) =>
      http.call(
        { method: "get", path: `${REPO}/git/file` },
        { params, query: { path, ref } },
      ),
  };
}

function refReads(http: LoreHttp, params: RepoParams) {
  return {
    branch: (name: string) =>
      http.call(
        { method: "get", path: `${REPO}/git/branch` },
        { params, query: { name } },
      ),
    compare: compareOf(http, params),
  };
}

function compareOf(http: LoreHttp, params: RepoParams): Compare {
  return ((
    base: string,
    head: string,
    options?: { commits: true },
  ): Promise<GitCompare> =>
    http.call(
      { method: "get", path: `${REPO}/git/compare` },
      {
        params,
        query: { base, head, commits: options?.commits ? "true" : undefined },
      },
    )) as Compare;
}

function commitReads(http: LoreHttp, params: RepoParams) {
  return {
    commits: ({ ref, limit }: { ref?: string; limit?: number } = {}) =>
      http.call(
        { method: "get", path: `${REPO}/git/commits` },
        { params, query: { ref, limit } },
      ),
    commitInfo: (sha: string) =>
      http.call(
        { method: "get", path: `${REPO}/git/commits/{sha}` },
        { params: { ...params, sha } },
      ),
    commitFiles: (sha: string) =>
      http.call(
        { method: "get", path: `${REPO}/git/commits/{sha}/files` },
        { params: { ...params, sha } },
      ),
  };
}

function branchWrites(http: LoreHttp, params: RepoParams) {
  return {
    createBranch: (name: string, sha: string) =>
      http.call(
        { method: "post", path: `${REPO}/git/branches` },
        { params, body: { name, sha } },
      ),
    resetBranch: (name: string, sha: string, guard: ResetGuard = {}) =>
      http.call(
        { method: "put", path: `${REPO}/git/branch` },
        { params, body: { name, sha, ...guard } },
      ),
  };
}

function commitWrites(http: LoreHttp, params: RepoParams) {
  return {
    commit: (branch: string, commit: Commit) =>
      http.call(
        { method: "post", path: `${REPO}/git/commits` },
        { params, body: { branch, ...commit } },
      ),
  };
}

function pullWrites(http: LoreHttp, params: RepoParams) {
  return {
    create: (draft: PullDraft) =>
      http.call(
        { method: "post", path: `${REPO}/git/pulls` },
        { params, body: draft },
      ),
    update: (number: number, edit: PullEdit) =>
      http.call(
        { method: "patch", path: `${REPO}/git/pulls/{number}` },
        { params: { ...params, number }, body: edit },
      ),
  };
}

function pullFileReads(http: LoreHttp, params: RepoParams) {
  return {
    pullFiles: (number: number) =>
      http.call(
        { method: "get", path: `${REPO}/pulls/{number}/files` },
        { params: { ...params, number } },
      ),
    checks: (ref: string) =>
      http.call(
        { method: "get", path: `${REPO}/git/checks` },
        { params, query: { ref } },
      ),
  };
}

function pullReads(http: LoreHttp, params: RepoParams) {
  return {
    openForHead: (branch: string) => firstPull(http, params, branch, "open"),
    lastClosedForHead: (branch: string) =>
      firstPull(http, params, branch, "closed"),
    forHead: async (branch: string, { state }: { state?: PullState } = {}) => {
      const { pulls } = await http.call(
        { method: "get", path: `${REPO}/git/pulls` },
        { params, query: { head: branch, state } },
      );

      return pulls;
    },
    get: (number: number) =>
      http.call(
        { method: "get", path: `${REPO}/git/pulls/{number}` },
        { params: { ...params, number } },
      ),
  };
}

async function firstPull(
  http: LoreHttp,
  params: RepoParams,
  head: string,
  state: PullState,
): Promise<GitPull | null> {
  const { pulls } = await http.call(
    { method: "get", path: `${REPO}/git/pulls` },
    { params, query: { head, state } },
  );

  return pulls[0] ?? null;
}
