// The fake Lore's git routes: a repository's facts, files, branches, commits, checks and pull requests, read from its seed.

import { enforceTrue } from "../lore-error.js";
import { gitOf, type GitPullSeed } from "./git-seed.js";
import { refuse } from "./refusal.js";
import { REPO, limitOf, repoOf, route, type Call } from "./route.js";

const DEFAULT_COMMITS = 20;
const MAX_COMPARE_COMMITS = 100;

/** The entry of a record the seed may not hold. */
function at<Value>(
  record: Record<string, Value>,
  key: string,
): Value | undefined {
  return record[key];
}

function gitIn(call: Call) {
  return gitOf(repoOf(call));
}

function queryOf({ query }: Call, name: string): string {
  const value = query.get(name);

  enforceTrue(value, refuse(400), `${name} is required`);

  return value;
}

function found<Value>(value: Value | undefined, what: string): Value {
  enforceTrue(value !== undefined, refuse(404), `${what} not found`);

  return value as Value;
}

export function pullView(call: Call, pull: GitPullSeed) {
  const { owner, repo } = call.params;

  return {
    ...pull,
    draft: pull.draft ?? false,
    url: `https://github.com/${owner}/${repo}/pull/${pull.number}`,
  };
}

function pullNumbered(call: Call): GitPullSeed {
  const number = Number(call.params.number);

  return found(
    gitIn(call).pulls.find((pull) => pull.number === number),
    `pull request ${call.params.number}`,
  );
}

function pullsOf(call: Call) {
  const head = call.query.get("head");
  const state = call.query.get("state");
  const wanted = gitIn(call).pulls.filter(
    (pull) =>
      (head === null || pull.branch === head) &&
      (state === null || (pull.state === "open") === (state === "open")),
  );

  return state === "closed" ? latestClosedFirst(wanted) : wanted;
}

function latestClosedFirst(pulls: GitPullSeed[]): GitPullSeed[] {
  return [...pulls].sort((a, b) =>
    (b.closedAt ?? "").localeCompare(a.closedAt ?? ""),
  );
}

function commitOf(call: Call) {
  const commits = Object.values(gitIn(call).commits).flat();

  return found(
    commits.find(({ sha }) => sha === call.params.sha),
    `commit ${call.params.sha}`,
  );
}

/** The commits head has that base lacks, oldest first, as GitHub's compare lists them. */
function commitsAhead(call: Call, base: string, head: string) {
  const { commits } = gitIn(call);
  const known = new Set((commits[base] ?? []).map(({ sha }) => sha));

  return (commits[head] ?? [])
    .filter(({ sha }) => !known.has(sha))
    .reverse()
    .slice(0, MAX_COMPARE_COMMITS)
    .map(({ sha, message, author }) => ({
      sha,
      message,
      author: author ?? null,
    }));
}

const fileRoutes = [
  route("get", `${REPO}/git`, (call) => {
    const { defaultBranch, visibility } = gitIn(call);

    return { defaultBranch, visibility };
  }),
  route("get", `${REPO}/git/file`, (call) => {
    const path = queryOf(call, "path");
    const { defaultBranch, files } = gitIn(call);
    const ref = call.query.get("ref") ?? defaultBranch;

    return { path, ref, text: found(at(files, ref)?.[path], `file ${path}`) };
  }),
  route("get", `${REPO}/git/branch`, (call) => {
    const name = queryOf(call, "name");

    return { name, sha: found(gitIn(call).branches[name], `branch ${name}`) };
  }),
  route("get", `${REPO}/git/compare`, (call) => {
    const base = queryOf(call, "base");
    const head = queryOf(call, "head");
    const comparison = gitIn(call).comparisons[`${base}...${head}`] ?? {
      ahead: 0,
      behind: 0,
      files: [],
    };

    return call.query.get("commits") === "true"
      ? { ...comparison, commits: commitsAhead(call, base, head) }
      : comparison;
  }),
];

const commitRoutes = [
  route("get", `${REPO}/git/commits`, (call) => {
    const { defaultBranch, commits } = gitIn(call);
    const ref = call.query.get("ref") ?? defaultBranch;
    const limit = limitOf(call.query, DEFAULT_COMMITS);

    return {
      commits: (commits[ref] ?? [])
        .slice(0, limit)
        .map(({ sha, message, date }) => ({ sha, message, date })),
    };
  }),
  route("get", `${REPO}/git/commits/{sha}`, (call) => {
    const { sha, message, parents } = commitOf(call);

    return { sha, message, parents };
  }),
  route("get", `${REPO}/git/commits/{sha}/files`, (call) => ({
    files: commitOf(call).files,
  })),
  route("get", `${REPO}/git/checks`, (call) => {
    const checks = at(gitIn(call).checks, queryOf(call, "ref"));

    return checks ?? { checkRuns: [], statuses: [] };
  }),
];

const pullRoutes = [
  route("get", `${REPO}/git/pulls`, (call) => ({
    pulls: pullsOf(call).map((pull) => pullView(call, pull)),
  })),
  route("get", `${REPO}/git/pulls/{number}`, (call) =>
    pullView(call, pullNumbered(call)),
  ),
  route("get", `${REPO}/pulls/{number}/files`, (call) => {
    pullNumbered(call);

    return { files: [] };
  }),
  route("get", `${REPO}/git/login`, (call) => {
    repoOf(call);

    return { login: call.state.login };
  }),
];

export const gitRoutes = [...fileRoutes, ...commitRoutes, ...pullRoutes];
