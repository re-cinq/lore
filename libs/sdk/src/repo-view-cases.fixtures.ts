// Every call of a repository's views, with the request it sends and an answer lore-api gives it.

import type { LoreClient } from "./lore-client.js";

const REPO = "/api/repos/acme/payments";
const LOOP = {
  key: "review",
  label: "Code review",
  description: "Reviews every pull request",
  enabled: true,
  paused: null,
  held: null,
};

export type ViewCase = [
  string,
  (lore: LoreClient) => Promise<unknown>,
  { method: string; url: string; body?: unknown },
  unknown,
];

const repo = (lore: LoreClient) => lore.project("acme/payments");

export const REPO_VIEW_CASES: ViewCase[] = [
  [
    "context.build posts the question to the context builder",
    (lore) =>
      repo(lore).context.build({
        query: "how do we retry webhooks?",
        max_tokens: 4000,
      }),
    {
      method: "POST",
      url: "/api/context",
      body: {
        query: "how do we retry webhooks?",
        max_tokens: 4000,
        repo: "acme/payments",
        backend: "lore-v2",
      },
    },
    { text: "Retry on 5xx, dedupe on event id.", builder: "on" },
  ],
  [
    "tasks.recent reads the repository's tasks",
    (lore) => repo(lore).tasks.recent(5),
    { method: "GET", url: "/api/repo-tasks?repo=acme%2Fpayments&limit=5" },
    {
      tasks: [
        {
          id: "t-1",
          description: "Onboard",
          task_type: "onboard",
          status: "merged",
          agent_id: null,
          pr_url: null,
          created_at: "2026-12-01T09:00:00.000Z",
        },
      ],
    },
  ],
  [
    "tasks.recent leaves out a limit it was not given",
    (lore) => repo(lore).tasks.recent(),
    { method: "GET", url: "/api/repo-tasks?repo=acme%2Fpayments" },
    { tasks: [] },
  ],
  [
    "loops.list reads the loops",
    (lore) => repo(lore).loops.list(),
    { method: "GET", url: `${REPO}/loops` },
    { loops: [LOOP] },
  ],
  [
    "loops.enable switches the review loop on",
    (lore) => repo(lore).loops.enable("review"),
    { method: "PUT", url: `${REPO}/loops/review`, body: { enabled: true } },
    { ok: true, key: "review", enabled: true },
  ],
  [
    "loops.disable switches the merge loop off",
    (lore) => repo(lore).loops.disable("merge"),
    { method: "PUT", url: `${REPO}/loops/merge`, body: { enabled: false } },
    { ok: true, key: "merge", enabled: false },
  ],
  [
    "loops.resume lifts a loop's pause",
    (lore) => repo(lore).loops.resume("implementation"),
    { method: "DELETE", url: `${REPO}/loops/implementation/pause` },
    { ok: true, key: "implementation", rerun_run_id: null },
  ],
  [
    "loops.startTicket starts one ticket on the implementation loop",
    (lore) => repo(lore).loops.startTicket(412),
    { method: "POST", url: `${REPO}/loops/implementation/tickets/412/start` },
    { ok: true, issue_number: 412 },
  ],
  [
    "plans.list reads the plans",
    (lore) => repo(lore).plans.list(),
    { method: "GET", url: `${REPO}/plans` },
    {
      plans: [
        {
          id: "plan-1",
          title: "Webhook retries",
          type: "feature",
          status: "in-review",
          version: 3,
          createdBy: "ana",
          updatedAt: "2026-12-03T12:00:00.000Z",
        },
      ],
    },
  ],
  [
    "plans.approve approves a plan as the person named",
    (lore) => repo(lore).plans.approve("plan-1", { approvedBy: "ana" }),
    {
      method: "POST",
      url: `${REPO}/plans/plan-1/approve`,
      body: { approvedBy: "ana" },
    },
    {
      schemaVersion: 1,
      id: "plan-1",
      repo: "acme/payments",
      type: "feature",
      templateVersion: 1,
      title: "Webhook retries",
      status: "approved",
      approval: {
        mode: "manual",
        approvedBy: "ana",
        approvedAt: "2026-12-04T10:00:00.000Z",
        version: 3,
      },
      version: 3,
      createdBy: "ana",
      updatedAt: "2026-12-04T10:00:00.000Z",
    },
  ],
  [
    "issues.list reads the open issues",
    (lore) => repo(lore).issues.list(),
    { method: "GET", url: `${REPO}/issues` },
    {
      issues: [
        {
          repo: "acme/payments",
          number: 412,
          title: "Retry webhooks",
          state: "open",
          labels: [],
        },
      ],
    },
  ],
  [
    "issues.list asks for the closed issues labelled lore-managed",
    (lore) =>
      repo(lore).issues.list({ state: "closed", labels: "lore-managed" }),
    {
      method: "GET",
      url: `${REPO}/issues?state=closed&labels=lore-managed`,
    },
    {
      issues: [
        {
          repo: "acme/payments",
          number: 412,
          title: "Retry webhooks",
          state: "closed",
          labels: ["lore-managed"],
        },
      ],
    },
  ],
  [
    "issues.get reads one issue",
    (lore) => repo(lore).issues.get(412),
    { method: "GET", url: `${REPO}/issues/412` },
    {
      number: 412,
      title: "Retry webhooks",
      state: "open",
      url: null,
      body: "Stripe retries for 3 days.",
    },
  ],
  [
    "issues.create files an issue",
    (lore) =>
      repo(lore).issues.create({
        title: "Retry webhooks",
        body: "Dedupe on event id.",
      }),
    {
      method: "POST",
      url: `${REPO}/issues`,
      body: { title: "Retry webhooks", body: "Dedupe on event id." },
    },
    {
      repo: "acme/payments",
      number: 413,
      title: "Retry webhooks",
      state: "open",
      labels: [],
    },
  ],
  [
    "issues.update edits an issue's title",
    (lore) => repo(lore).issues.update(413, { title: "Retry Stripe webhooks" }),
    {
      method: "PATCH",
      url: `${REPO}/issues/413`,
      body: { title: "Retry Stripe webhooks" },
    },
    { ok: true },
  ],
  [
    "tickets.search searches the tickets",
    (lore) =>
      repo(lore).tickets.search({ query: "retry webhooks", state: "all" }),
    {
      method: "GET",
      url: `${REPO}/tickets/search?query=retry+webhooks&state=all`,
    },
    {
      tickets: [
        {
          number: 412,
          title: "Retry webhooks",
          state: "open",
          labels: [],
          url: null,
          score: 0.83,
          excerpt: "Stripe retries",
        },
      ],
    },
  ],
  [
    "knowledge.search searches the knowledge layer for one kind",
    (lore) =>
      repo(lore).knowledge.search({
        query: "retry webhooks",
        kind: "docs",
        limit: 5,
      }),
    {
      method: "GET",
      url: `${REPO}/knowledge/search?query=retry+webhooks&kind=docs&limit=5`,
    },
    {
      status: "ok",
      hits: [
        {
          kind: "docs",
          key: "doc:specs/webhooks/spec.md",
          text: "Stripe retries a webhook for 3 days.",
          score: 0.83,
          seq: 0,
        },
      ],
      has_more: false,
    },
  ],
  [
    "knowledge.fetch reads one item by its kind and key",
    (lore) => repo(lore).knowledge.fetch("docs", "doc:specs/webhooks/spec.md"),
    {
      method: "GET",
      url: `${REPO}/knowledge/items?kind=docs&key=doc%3Aspecs%2Fwebhooks%2Fspec.md`,
    },
    { status: "found", content: "# Webhooks" },
  ],
  [
    "trace.read reads one kind of the traceability graph",
    (lore) => repo(lore).trace.read("specs"),
    { method: "GET", url: `${REPO}/trace/specs` },
    { specs: ["specs/webhooks/spec.md"] },
  ],
];
