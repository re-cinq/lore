import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LoreClient } from "./lore-client.js";
import { startStubLore, type StubLore } from "./stub-lore.fixtures.js";

const TOKEN = "lore_tok_views";
const REPO = "/api/repos/acme/payments";
const RUN = {
  id: "run-1",
  blueprintName: "implementation-loop",
  taskId: null,
  repo: "acme/payments",
  branch: "lore/412",
  subjectKey: null,
  args: { issue: 412, labels: ["priority:high"] },
  status: "running",
  outcome: null,
  reason: null,
  blueprintHash: null,
  graph: null,
  resumedFromRunId: null,
  resumedFromNodeId: null,
  inheritedNodeCount: 0,
  createdAt: "2026-12-04T10:00:00.000Z",
  startedAt: null,
  finishedAt: null,
};
const LOOP = {
  key: "review",
  label: "Code review",
  description: "Reviews every pull request",
  enabled: true,
  paused: null,
  held: null,
};

type Case = [
  string,
  (lore: LoreClient) => Promise<unknown>,
  { method: string; url: string; body?: unknown },
  unknown,
];

const repo = (lore: LoreClient) => lore.project("acme/payments");

const CASES: Case[] = [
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
    "trace.read reads one kind of the traceability graph",
    (lore) => repo(lore).trace.read("specs"),
    { method: "GET", url: `${REPO}/trace/specs` },
    { specs: ["specs/webhooks/spec.md"] },
  ],
  [
    "memory.write writes a memory",
    (lore) =>
      lore.memory.write({
        key: "gotchas/webhooks",
        value: "Dedupe on event id.",
      }),
    {
      method: "POST",
      url: "/api/memory",
      body: {
        action: "write",
        key: "gotchas/webhooks",
        value: "Dedupe on event id.",
      },
    },
    {
      key: "gotchas/webhooks",
      version: 1,
      agent_id: "acme-bot",
      created_at: "2026-12-04T10:00:00.000Z",
    },
  ],
  [
    "memory.search searches memories and facts",
    (lore) => lore.memory.search({ query: "webhook retries", limit: 5 }),
    {
      method: "POST",
      url: "/api/memory",
      body: { action: "search", query: "webhook retries", limit: 5 },
    },
    [
      {
        key: "gotchas/webhooks",
        value: "Dedupe on event id.",
        score: 0.83,
        agent_id: "acme-bot",
        source: "memory",
      },
    ],
  ],
  [
    "episodes.write writes an episode",
    (lore) =>
      lore.episodes.write({
        content: "Deploy rolled back.",
        source: "acme-bot",
      }),
    {
      method: "POST",
      url: "/api/episode",
      body: { content: "Deploy rolled back.", source: "acme-bot" },
    },
    { status: "ok", episode_id: "ep-1" },
  ],
  [
    "runs.list reads a page of runs for one repository",
    (lore) => lore.runs.list({ repo: "acme/payments", limit: 20 }),
    { method: "GET", url: "/api/floor-runs?repo=acme%2Fpayments&limit=20" },
    { runs: [], next_cursor: null },
  ],
  [
    "runs.get reads one run",
    (lore) => lore.runs.get("run-1"),
    { method: "GET", url: "/api/assembly-runs/run-1" },
    { line: RUN, definitionKnown: false, nodes: [] },
  ],
  [
    "runs.get percent-encodes an id holding a space and a slash",
    (lore) => lore.runs.get("run 1/x"),
    { method: "GET", url: "/api/assembly-runs/run%201%2Fx" },
    { line: RUN, definitionKnown: false, nodes: [] },
  ],
  [
    "runs.nodeLogs reads one station's logs",
    (lore) => lore.runs.nodeLogs("run-1", "tdd-round"),
    { method: "GET", url: "/api/assembly-runs/run-1/nodes/tdd-round/logs" },
    {
      available: false,
      logs: null,
      phase: "Succeeded",
      podName: null,
      archived: true,
    },
  ],
  [
    "lines.start starts a line on an issue",
    (lore) =>
      lore.lines.start("triage", {
        repo: "github.com/acme/payments",
        startItems: {
          issue_url: {
            kind: "value",
            ref: "https://github.com/acme/payments/issues/412",
            by: "acme-bot",
          },
        },
      }),
    {
      method: "POST",
      url: "/api/floor/assembly-lines/triage/start",
      body: {
        repo: "github.com/acme/payments",
        startItems: {
          issue_url: {
            kind: "value",
            ref: "https://github.com/acme/payments/issues/412",
            by: "acme-bot",
          },
        },
      },
    },
    {
      run: {
        id: "run-2",
        lineId: "triage",
        lineHash: "h1",
        repo: "github.com/acme/payments",
        subjectKey: null,
        startItems: {},
        outcome: null,
        reason: null,
        createdAt: "2026-12-04T10:00:00.000Z",
        finishedAt: null,
      },
      joined: false,
    },
  ],
];

describe("LoreClient views", () => {
  let stub: StubLore;

  beforeAll(async () => {
    stub = await startStubLore();
  });
  afterAll(() => stub.close());

  it.each(CASES)(
    "sends the route its request and answers its typed body: %s",
    async (_name, call, request, answer) => {
      stub.answer({ status: 200, body: answer });
      const lore = new LoreClient({ url: `${stub.url}/`, token: TOKEN });

      const result = await call(lore);

      expect({ result, received: stub.received.at(-1) }).toEqual({
        result: answer,
        received: {
          ...request,
          body: request.body,
          authorization: `Bearer ${TOKEN}`,
        },
      });
    },
  );
});

describe("LoreClient options", () => {
  let stub: StubLore;

  beforeAll(async () => {
    stub = await startStubLore();
  });
  afterAll(() => stub.close());

  it("sends no Authorization header when the token is empty", async () => {
    stub.answer({ status: 200, body: { runs: [], next_cursor: null } });

    await new LoreClient({ url: stub.url, token: "" }).runs.list();

    expect(stub.received.at(-1)?.authorization).toBeUndefined();
  });

  it("sends every call through the fetch it was given", async () => {
    stub.answer({ status: 200, body: { runs: [], next_cursor: null } });
    const sent: string[] = [];
    const recording: typeof fetch = (input, init) => {
      sent.push(`${init?.method} ${String(input)}`);

      return fetch(input, { ...init, signal: AbortSignal.timeout(5000) });
    };

    await new LoreClient({
      url: stub.url,
      token: TOKEN,
      fetch: recording,
    }).runs.list({ limit: 2 });

    expect(sent).toEqual([`GET ${stub.url}/api/floor-runs?limit=2`]);
  });
});
