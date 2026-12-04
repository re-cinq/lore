// The fake Lore's routes over one repository's issues, and the ticket search over them.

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

function rowOf(repo: string, { number, title, state, labels }: Issue) {
  return { repo, number, title, state, labels };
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

const issueReads = [
  route("get", `${REPO}/issues`, (call) => {
    const { name, issues } = repoOf(call);
    const state = stateOf(call.query, ["open", "closed"], "open");
    const labels = (call.query.get("labels") ?? "").split(",").filter(Boolean);

    return {
      issues: issues
        .filter((issue) => issue.state === state)
        .filter((issue) => labels.every((one) => issue.labels.includes(one)))
        .map((issue) => rowOf(name, issue)),
    };
  }),
  route("get", `${REPO}/issues/{number}`, (call) => {
    const { number, title, state, body } = issueOf(call);

    return { number, title, state, url: null, body };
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
    const issue: Issue = { number, title, body, state: "open", labels };

    repo.issues.push(issue);

    return rowOf(repo.name, issue);
  }),
  route("patch", `${REPO}/issues/{number}`, (call) => {
    const issue = issueOf(call);

    issue.title = call.body.title ?? issue.title;
    issue.body = call.body.body ?? issue.body;

    return { ok: true };
  }),
];

export const issueRoutes = [...issueReads, ...issueWrites];
