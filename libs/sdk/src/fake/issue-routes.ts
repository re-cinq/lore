// The fake Lore's routes over one repository's issues, the ticket search over them, and the issue search across the repositories it holds.

import { enforceTrue } from "../lore-error.js";
import { refuse } from "./refusal.js";
import { REPO, limitOf, repoOf, route, scoreOf, type Call } from "./route.js";
import type { RepoState } from "./state.js";

type Issue = RepoState["issues"][number];

const DEFAULT_TICKETS = 5;
const EXCERPT_LENGTH = 200;

function issueOf(call: Call): Issue {
  const number = Number(call.params.number);
  const issue = repoOf(call).issues.find((one) => one.number === number);

  enforceTrue(issue, refuse(404), `issue #${call.params.number} not found`);

  return issue;
}

function commentsOf(issue: Issue) {
  issue.comments ??= [];

  return issue.comments;
}

function rowOf(repo: string, { number, title, state, labels }: Issue) {
  return { repo, number, title, state, labels };
}

/** The extra fields of the answers that took `detail=true`. */
export function detailedRowOf(repo: string, issue: Issue) {
  return {
    ...rowOf(repo, issue),
    body: issue.body,
    author: issue.author ?? null,
  };
}

export function issuesMatching(
  issues: Issue[],
  query: URLSearchParams,
  fallbackState: string,
) {
  const state = stateOf(query, ["open", "closed", "all"], fallbackState);
  const labels = (query.get("labels") ?? "").split(",").filter(Boolean);
  const creator = query.get("creator");

  return issues
    .filter((issue) => state === "all" || issue.state === state)
    .filter((issue) => labels.every((one) => issue.labels.includes(one)))
    .filter((issue) => !creator || issue.author === creator);
}

function stateOf(query: URLSearchParams, allowed: string[], fallback: string) {
  const state = query.get("state") ?? fallback;

  enforceTrue(
    allowed.includes(state),
    refuse(400),
    `state must be one of ${allowed.join(", ")}`,
  );

  return state;
}

function ticketOf(
  { number, title, state, labels, body }: Issue,
  query: string,
) {
  return {
    number,
    title,
    state,
    labels,
    url: null,
    score: scoreOf(query, `${title} ${body}`),
    excerpt: body.slice(0, EXCERPT_LENGTH),
  };
}

function detailOf(query: URLSearchParams): boolean {
  const detail = query.get("detail");

  enforceTrue(
    detail === null || detail === "true",
    refuse(400),
    "detail must be true",
  );

  return detail === "true";
}

const issueReads = [
  route("get", `${REPO}/issues`, (call) => {
    const { name, issues } = repoOf(call);
    const rowFor = detailOf(call.query) ? detailedRowOf : rowOf;

    return {
      issues: issuesMatching(issues, call.query, "open").map((issue) =>
        rowFor(name, issue),
      ),
    };
  }),
  route("get", `${REPO}/issues/{number}`, (call) => {
    const issue = issueOf(call);
    const { number, title, state, body, labels, author, pullRequest } = issue;

    return {
      number,
      title,
      state,
      url: null,
      body,
      ...(detailOf(call.query)
        ? { labels, author: author ?? null, pullRequest: pullRequest ?? false }
        : {}),
    };
  }),
  route("get", `${REPO}/tickets/search`, (call) => {
    const query = call.query.get("query");
    const state = stateOf(call.query, ["open", "closed", "all"], "all");

    enforceTrue(query, refuse(400), "query is required");

    const { issues } = repoOf(call);

    return {
      tickets: issues
        .filter((issue) => state === "all" || issue.state === state)
        .map((issue) => ticketOf(issue, query))
        .filter((ticket) => ticket.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limitOf(call.query, DEFAULT_TICKETS)),
    };
  }),
];

const issueWrites = [
  route("post", `${REPO}/issues`, (call) => {
    const repo = repoOf(call);
    const { title, body, labels = [] } = call.body;
    const number = Math.max(0, ...repo.issues.map((issue) => issue.number)) + 1;
    const issue: Issue = {
      number,
      title,
      body,
      state: "open",
      labels,
    };

    repo.issues.push(issue);

    return rowOf(repo.name, issue);
  }),
  route("patch", `${REPO}/issues/{number}`, (call) => {
    const issue = issueOf(call);

    issue.title = call.body.title ?? issue.title;
    issue.body = call.body.body ?? issue.body;
    issue.labels = call.body.labels ?? issue.labels;
    issue.state = call.body.state ?? issue.state;

    return { ok: true };
  }),
];

const BOT_AUTHOR = { login: "lore[bot]", id: 0 };
const WRITE_LEVELS = ["write", "admin"];

const issueExtras = [
  route("post", `${REPO}/issues/{number}/labels`, (call) => {
    const issue = issueOf(call);

    issue.labels = [...new Set([...issue.labels, ...call.body.labels])];

    return { ok: true };
  }),
  route("delete", `${REPO}/issues/{number}/labels/{label}`, (call) => {
    const issue = issueOf(call);

    issue.labels = issue.labels.filter((label) => label !== call.params.label);

    return { ok: true };
  }),
  route("get", `${REPO}/issues/{number}/comments`, (call) => ({
    comments: [...commentsOf(issueOf(call))].sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    ),
  })),
  route("post", `${REPO}/issues/{number}/comments`, (call) => {
    const { name } = repoOf(call);
    const issue = issueOf(call);
    const comments = commentsOf(issue);
    const id = Math.max(0, ...comments.map((comment) => comment.id)) + 1;
    const at = call.state.now();

    comments.push({
      id,
      author: BOT_AUTHOR,
      body: call.body.body,
      createdAt: at,
      updatedAt: at,
    });

    return {
      id,
      url: `https://github.com/${name}/issues/${issue.number}#issuecomment-${id}`,
    };
  }),
  route("get", `${REPO}/collaborators/{login}/permission`, (call) => {
    const { login } = call.params;
    const level = repoOf(call).collaborators[login] ?? "none";

    return { login, canWrite: WRITE_LEVELS.includes(level) };
  }),
];

const issueSearch = [
  route("get", "/api/issues", ({ state, query }) => {
    enforceTrue(
      query.get("labels") || query.get("creator"),
      refuse(400),
      "labels or creator is required",
    );

    return {
      issues: [...state.repos.values()].flatMap((repo) =>
        issuesMatching(repo.issues, query, "open").map((issue) => ({
          ...detailedRowOf(repo.name, issue),
          url: null,
        })),
      ),
      failed: [],
    };
  }),
];

export const issueRoutes = [
  ...issueReads,
  ...issueWrites,
  ...issueExtras,
  ...issueSearch,
];
