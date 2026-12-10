// A repository's git reads (specs/lore-sdk): its facts, files, branches, commits, checks and pull requests, each one lore-api route.

import type { components } from "./generated/schema.js";
import type { LoreHttp } from "./lore-http.js";

type GitPull = components["schemas"]["GitPull"];

const REPO = "/api/repos/{owner}/{repo}";

interface RepoParams {
  owner: string;
  repo: string;
}

export function gitView(http: LoreHttp, params: RepoParams) {
  return {
    ...fileReads(http, params),
    ...refReads(http, params),
    ...commitReads(http, params),
    ...pullFileReads(http, params),
    pulls: pullReads(http, params),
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
    compare: (base: string, head: string) =>
      http.call(
        { method: "get", path: `${REPO}/git/compare` },
        { params, query: { base, head } },
      ),
  };
}

function commitReads(http: LoreHttp, params: RepoParams) {
  return {
    commits: ({ ref, limit }: { ref?: string; limit?: number } = {}) =>
      http.call(
        { method: "get", path: `${REPO}/git/commits` },
        { params, query: { ref, limit } },
      ),
    commitFiles: (sha: string) =>
      http.call(
        { method: "get", path: `${REPO}/git/commits/{sha}/files` },
        { params: { ...params, sha } },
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
  state: "open" | "closed",
): Promise<GitPull | null> {
  const { pulls } = await http.call(
    { method: "get", path: `${REPO}/git/pulls` },
    { params, query: { head, state } },
  );

  return pulls[0] ?? null;
}
