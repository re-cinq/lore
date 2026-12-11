// Every call of the organization's views, with the request it sends and an answer lore-api gives it.

import { NOTES_HASH } from "./fake/seed.fixtures.js";
import type { ViewCase } from "./repo-view-cases.fixtures.js";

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

export const ORG_VIEW_CASES: ViewCase[] = [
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
    "projects.list reads a page of the onboarded repositories",
    (lore) => lore.projects.list({ limit: 2, offset: 1 }),
    { method: "GET", url: "/api/repos/onboarded?limit=2&offset=1" },
    {
      repos: [
        {
          full_name: "acme/payments",
          owner: "acme",
          name: "payments",
          team: "billing",
          onboarded_at: "2026-08-01T00:00:00.000Z",
          last_ingested_at: null,
          onboarding_pr_merged: true,
        },
      ],
      total: 2,
      limit: 2,
      offset: 1,
    },
  ],
  [
    "runs.list reads a page of runs for one repository",
    (lore) => lore.runs.list({ repo: "acme/payments", limit: 20 }),
    {
      method: "GET",
      url: "/api/floor-runs?repo=acme%2Fpayments&limit=20&startItems=true",
    },
    { runs: [], next_cursor: null },
  ],
  [
    "runs.list reads the open runs of one line, with their start items",
    (lore) => lore.runs.list({ open: true, line: "implementation-loop" }),
    {
      method: "GET",
      url: "/api/floor-runs?open=true&line=implementation-loop&startItems=true",
    },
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
    "runs.bag reads the items a run holds",
    (lore) => lore.runs.bag("run-1"),
    { method: "GET", url: "/api/assembly-runs/run-1/bag" },
    {
      run: {
        id: "run-1",
        repo: "acme/payments",
        lineId: "implementation-loop",
        outcome: null,
        reason: null,
      },
      bag: {
        review_notes: { kind: "file", ref: NOTES_HASH, by: "tdd-round" },
        branch: { kind: "git", ref: "lore/412", by: "lore", sha: "abc123" },
      },
    },
  ],
  [
    "runs.visits reads the open visits of one station",
    (lore) => lore.runs.visits("run-1", { node: "gate", open: true }),
    {
      method: "GET",
      url: "/api/assembly-runs/run-1/visits?node=gate&open=true",
    },
    {
      visits: [
        {
          id: "visit-2",
          nodeId: "gate",
          iteration: 2,
          openedAt: "2026-12-04T10:00:00.000Z",
          closedAt: null,
          brief: { needs: { branch: "lore/412" } },
          report: null,
        },
      ],
    },
  ],
  [
    "runs.answerVisit answers a visit with a report",
    (lore) =>
      lore.runs.answerVisit("run-1", "visit-2", {
        name: "station_run.reported",
        payload: { report: { outcome: "approved" } },
        dedupeKey: "answer-visit-2",
      }),
    {
      method: "POST",
      url: "/api/assembly-runs/run-1/visits/visit-2/answer",
      body: {
        name: "station_run.reported",
        payload: { report: { outcome: "approved" } },
        dedupeKey: "answer-visit-2",
      },
    },
    { deadAt: null, droppedAt: null, lastError: null },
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
  [
    "projects.organisation lists the organization's repositories and which are onboarded",
    (lore) => lore.projects.organisation(),
    { method: "GET", url: "/api/github/repositories" },
    {
      repositories: [
        {
          fullName: "acme/payments",
          owner: "acme",
          name: "payments",
          visibility: "private",
          onboarded: true,
        },
      ],
    },
  ],
  [
    "projects.organisation with archived false asks for the repositories that are not archived",
    (lore) => lore.projects.organisation({ archived: false }),
    { method: "GET", url: "/api/github/repositories?archived=false" },
    { repositories: [] },
  ],
];
