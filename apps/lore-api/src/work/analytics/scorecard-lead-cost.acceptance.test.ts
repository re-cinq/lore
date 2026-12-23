import { describe, expect, it } from "vitest";
import type { CostsRow, RunView } from "@re-cinq/floor-client";
import {
  recordedFloor,
  type FloorRequest,
} from "@re-cinq/lore-shared/floor/recorded-floor.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import {
  computeScorecardLeadCost,
  type ScorecardPullRecord,
} from "./scorecard-lead-cost.js";

interface SeededRun {
  run: RunView;
  cost: CostsRow | null;
}

interface IssueEventRecord {
  event: string;
  label?: string;
  createdAt: string;
}

const REFERENCE_NOW = new Date("2026-12-22T12:00:00.000Z");

const WINDOW_LEAD_SECONDS = [
  600, 1200, 1800, 2400, 3000, 3600, 4200, 4800, 5400, 6000, 6600, 7200, 7800,
  8400, 9000, 9600, 10200, 10800, 10800, 14400, 18000,
] as const;

describe("Scorecard lead time and cost per merged change (FR-041)", () => {
  it.extend({
    spec: ["specs/pdlc-scorecard/spec.md#FR-041"],
  })(
    "recomputes live median and P85 lead time and average cost per merged loop change in the 30-day window from the same per-item list, without computing idea-to-ticket-queued or merge-to-deploy",
    async () => {
      const fixture = buildWindowFixture();
      const recorded = recordedFloor(answerForSeededRuns(fixture.runs));
      const runsForCalls: string[] = [];

      const scorecard = await computeScorecardLeadCost({
        pulls: fixture.pulls,
        now: REFERENCE_NOW,
        listIssueEvents: async (repo, issueNumber) =>
          fixture.events.get(`${repo}#${issueNumber}`) ?? [],
        runsFor: async (repo) => {
          runsForCalls.push(repo);

          return new FloorRuns(repo, recorded.floor);
        },
      });

      expect({
        windowDays: scorecard.windowDays,
        leadTime: scorecard.leadTime,
        cost: scorecard.cost,
        firstItem: scorecard.items[0],
        runsForCalls,
        assemblyRunRequests: recorded.requests
          .filter((request) => request.path.startsWith("/assembly-runs"))
          .map(
            (request) => new URL(request.path, "http://floor.test").pathname,
          ),
      }).toEqual({
        windowDays: 30,
        leadTime: {
          medianSeconds: 6600,
          p85Seconds: 10800,
          itemCount: 21,
        },
        cost: {
          averageUsd: 2,
          itemCount: 21,
        },
        firstItem: {
          repo: "acme/app",
          issueNumber: 1,
          prNumber: 1001,
          branch: "lore/implementation-loop/issue-1",
          queuedAt: "2026-12-01T09:50:00.000Z",
          openedAt: "2026-12-01T09:55:00.000Z",
          mergedAt: "2026-12-01T10:00:00.000Z",
          leadTimeSeconds: 600,
          costUsd: 1,
          runIds: ["run-win-1-a", "run-win-1-b"],
        },
        runsForCalls: ["acme/app"],
        assemblyRunRequests: ["/assembly-runs"],
      });

      expect(scorecard.items.map((entry) => entry.issueNumber)).toEqual(
        Array.from({ length: 21 }, (_unused, index) => index + 1),
      );

      expect(
        "ideaToQueuedSeconds" in scorecard ||
          "mergeToDeploySeconds" in scorecard ||
          scorecard.items.some(
            (entry) =>
              "ideaToQueuedSeconds" in entry || "mergeToDeploySeconds" in entry,
          ),
      ).toBe(false);
    },
  );

  it.extend({
    spec: ["specs/pdlc-scorecard/spec.md#FR-041"],
  })(
    "matches loop-merge-handlers latest-active-priority lead time and change-cost-metric cost definitions, omitting merged pull requests with missing mergedAt and treating missing priority labels, absent run cost rows, or partially priced runs as null rather than zero",
    async () => {
      const fixture = buildDefinitionsFixture();
      const recorded = recordedFloor(answerForSeededRuns(fixture.runs));

      const scorecard = await computeScorecardLeadCost({
        pulls: fixture.pulls,
        now: REFERENCE_NOW,
        listIssueEvents: async (repo, issueNumber) =>
          fixture.events.get(`${repo}#${issueNumber}`) ?? [],
        runsFor: async (repo) => new FloorRuns(repo, recorded.floor),
      });

      const emptyScorecard = await computeScorecardLeadCost({
        pulls: [],
        now: REFERENCE_NOW,
        listIssueEvents: async () => [],
        runsFor: async (repo) => new FloorRuns(repo, recorded.floor),
      });

      expect({
        leadTime: scorecard.leadTime,
        cost: scorecard.cost,
      }).toEqual({
        leadTime: {
          medianSeconds: 14400,
          p85Seconds: 32400,
          itemCount: 3,
        },
        cost: {
          averageUsd: 4,
          itemCount: 2,
        },
      });

      expect(scorecard.items).toEqual([
        {
          repo: "acme/app",
          issueNumber: 42,
          prNumber: 142,
          branch: "lore/implementation-loop/issue-42",
          queuedAt: "2026-12-20T01:00:00.000Z",
          openedAt: "2026-12-20T06:00:00.000Z",
          mergedAt: "2026-12-20T10:00:00.000Z",
          leadTimeSeconds: 32400,
          costUsd: 4.75,
          runIds: ["run-42-plan", "run-42-ticket", "run-42-upkeep"],
        },
        {
          repo: "acme/app",
          issueNumber: 43,
          prNumber: 143,
          branch: "lore/implementation-loop/issue-43",
          queuedAt: null,
          openedAt: "2026-12-20T06:00:00.000Z",
          mergedAt: "2026-12-20T08:00:00.000Z",
          leadTimeSeconds: null,
          costUsd: 3.25,
          runIds: ["run-43-ok"],
        },
        {
          repo: "acme/app",
          issueNumber: 44,
          prNumber: 144,
          branch: "lore/implementation-loop/issue-44",
          queuedAt: "2026-12-20T04:00:00.000Z",
          openedAt: "2026-12-20T06:00:00.000Z",
          mergedAt: "2026-12-20T08:00:00.000Z",
          leadTimeSeconds: 14400,
          costUsd: null,
          runIds: ["run-44-priced", "run-44-partial"],
        },
        {
          repo: "acme/app",
          issueNumber: 45,
          prNumber: 145,
          branch: "lore/implementation-loop/issue-45",
          queuedAt: "2026-12-20T05:00:00.000Z",
          openedAt: "2026-12-20T06:00:00.000Z",
          mergedAt: "2026-12-20T08:00:00.000Z",
          leadTimeSeconds: 10800,
          costUsd: null,
          runIds: ["run-45-unrecorded-cost"],
        },
      ]);

      expect(emptyScorecard).toEqual({
        windowDays: 30,
        leadTime: {
          medianSeconds: null,
          p85Seconds: null,
          itemCount: 0,
        },
        cost: {
          averageUsd: null,
          itemCount: 0,
        },
        items: [],
      });
    },
  );
});

function buildWindowFixture(): {
  pulls: ScorecardPullRecord[];
  events: Map<string, IssueEventRecord[]>;
  runs: SeededRun[];
} {
  const pulls: ScorecardPullRecord[] = [];
  const events = new Map<string, IssueEventRecord[]>();
  const runs: SeededRun[] = [];
  const mergedBaseMs = Date.parse("2026-12-01T10:00:00.000Z");

  WINDOW_LEAD_SECONDS.forEach((seconds, index) => {
    const issueNumber = index + 1;
    const mergedAtMs = mergedBaseMs + index * 3_600_000;
    const queuedAt = new Date(mergedAtMs - seconds * 1000).toISOString();
    const openedAt = new Date(mergedAtMs - 300_000).toISOString();
    const mergedAt = new Date(mergedAtMs).toISOString();
    const branch = `lore/implementation-loop/issue-${issueNumber}`;
    const itemCostUsd = (index % 3) + 1;

    pulls.push({
      repo: "acme/app",
      prNumber: 1000 + issueNumber,
      branch,
      merged: true,
      openedAt,
      mergedAt,
    });
    events.set(`acme/app#${issueNumber}`, [
      { event: "labeled", label: "priority:medium", createdAt: queuedAt },
    ]);
    runs.push(
      ticketRun(`run-win-${issueNumber}-a`, issueNumber, {
        outcome: "failed",
        costUsd: 0.5,
      }),
      ticketRun(`run-win-${issueNumber}-b`, issueNumber, {
        outcome: "completed",
        costUsd: itemCostUsd - 0.5,
      }),
    );
  });

  pulls.push(
    {
      repo: "acme/app",
      prNumber: 1090,
      branch: "lore/implementation-loop/issue-90",
      merged: false,
      openedAt: "2026-12-19T08:00:00.000Z",
      mergedAt: null,
    },
    {
      repo: "acme/app",
      prNumber: 1091,
      branch: "feature/non-loop",
      merged: true,
      openedAt: "2026-12-19T08:00:00.000Z",
      mergedAt: "2026-12-20T10:00:00.000Z",
    },
    {
      repo: "acme/app",
      prNumber: 1092,
      branch: "lore/implementation-loop/issue-92",
      merged: true,
      openedAt: "2026-11-19T08:00:00.000Z",
      mergedAt: "2026-11-20T10:00:00.000Z",
    },
  );
  events.set("acme/app#92", [
    {
      event: "labeled",
      label: "priority:high",
      createdAt: "2026-11-19T06:00:00.000Z",
    },
  ]);
  runs.push(
    ticketRun("run-90-closed", 90, { outcome: "failed", costUsd: 9 }),
    ticketRun("run-92-old", 92, { outcome: "completed", costUsd: 12 }),
  );

  return { pulls, events, runs };
}

function buildDefinitionsFixture(): {
  pulls: ScorecardPullRecord[];
  events: Map<string, IssueEventRecord[]>;
  runs: SeededRun[];
} {
  const pulls: ScorecardPullRecord[] = [
    {
      repo: "acme/app",
      prNumber: 142,
      branch: "lore/implementation-loop/issue-42",
      merged: true,
      openedAt: "2026-12-20T06:00:00.000Z",
      mergedAt: "2026-12-20T10:00:00.000Z",
    },
    {
      repo: "acme/app",
      prNumber: 143,
      branch: "lore/implementation-loop/issue-43",
      merged: true,
      openedAt: "2026-12-20T06:00:00.000Z",
      mergedAt: "2026-12-20T08:00:00.000Z",
    },
    {
      repo: "acme/app",
      prNumber: 144,
      branch: "lore/implementation-loop/issue-44",
      merged: true,
      openedAt: "2026-12-20T06:00:00.000Z",
      mergedAt: "2026-12-20T08:00:00.000Z",
    },
    {
      repo: "acme/app",
      prNumber: 145,
      branch: "lore/implementation-loop/issue-45",
      merged: true,
      openedAt: "2026-12-20T06:00:00.000Z",
      mergedAt: "2026-12-20T08:00:00.000Z",
    },
    {
      repo: "acme/app",
      prNumber: 146,
      branch: "lore/implementation-loop/issue-46",
      merged: true,
      openedAt: "2026-12-20T06:00:00.000Z",
      mergedAt: null,
    },
  ];

  const events = new Map<string, IssueEventRecord[]>([
    [
      "acme/app#42",
      [
        {
          event: "labeled",
          label: "priority:low",
          createdAt: "2026-12-20T01:00:00.000Z",
        },
        {
          event: "labeled",
          label: "priority:high",
          createdAt: "2026-12-20T03:00:00.000Z",
        },
        {
          event: "unlabeled",
          label: "priority:high",
          createdAt: "2026-12-20T04:00:00.000Z",
        },
        {
          event: "labeled",
          label: "priority:urgent",
          createdAt: "2026-12-20T07:00:00.000Z",
        },
      ],
    ],
    [
      "acme/app#43",
      [
        {
          event: "labeled",
          label: "bug",
          createdAt: "2026-12-20T01:00:00.000Z",
        },
        {
          event: "labeled",
          label: "priority:high",
          createdAt: "2026-12-20T02:00:00.000Z",
        },
        {
          event: "unlabeled",
          label: "priority:high",
          createdAt: "2026-12-20T03:00:00.000Z",
        },
      ],
    ],
    [
      "acme/app#44",
      [
        {
          event: "labeled",
          label: "priority:low",
          createdAt: "2026-12-20T01:00:00.000Z",
        },
        {
          event: "labeled",
          label: "priority:medium",
          createdAt: "2026-12-20T04:00:00.000Z",
        },
      ],
    ],
    [
      "acme/app#45",
      [
        {
          event: "labeled",
          label: "priority:medium",
          createdAt: "2026-12-20T05:00:00.000Z",
        },
      ],
    ],
    [
      "acme/app#46",
      [
        {
          event: "labeled",
          label: "priority:high",
          createdAt: "2026-12-20T01:00:00.000Z",
        },
      ],
    ],
  ]);

  const runs: SeededRun[] = [
    planTaskRun("run-42-plan", 42, "spec-task-42", {
      outcome: "failed",
      costUsd: 1.5,
    }),
    ticketRun("run-42-ticket", 42, { outcome: "completed", costUsd: 2.5 }),
    upkeepRun("run-42-upkeep", 42, 142, 0.75),
    reviewRun("run-42-review", 142, 9),
    ticketRun("run-43-ok", 43, { outcome: "completed", costUsd: 3.25 }),
    ticketRun("run-44-priced", 44, { outcome: "completed", costUsd: 2 }),
    ticketRun("run-44-partial", 44, {
      outcome: "completed",
      costUsd: 1,
      visitsMissingCost: 1,
    }),
    ticketRun("run-45-unrecorded-cost", 45, {
      outcome: "completed",
      costUsd: null,
    }),
    ticketRun("run-46-null-merged-at", 46, {
      outcome: "completed",
      costUsd: 10,
    }),
  ];

  return { pulls, events, runs };
}

function ticketRun(
  id: string,
  issueNumber: number,
  options: {
    outcome: RunView["outcome"];
    costUsd: number | null;
    visitsMissingCost?: number;
  },
): SeededRun {
  const run: RunView = {
    id,
    lineId: "implementation-loop",
    lineHash: "hash-impl-loop",
    repo: "github.com/acme/app",
    subjectKey: `backlog:ticket-${issueNumber}`,
    startItems: {
      repo: {
        kind: "git",
        ref: `github.com/acme/app@lore/implementation-loop/issue-${issueNumber}`,
        by: "lore",
      },
      issue_number: { kind: "value", ref: String(issueNumber), by: "lore" },
    },
    outcome: options.outcome,
    reason: null,
    createdAt: "2026-12-20T02:00:00Z",
    finishedAt: "2026-12-20T02:10:00Z",
  };

  return {
    run,
    cost: costRowFor(id, {
      costUsd: options.costUsd,
      visitsMissingCost: options.visitsMissingCost,
    }),
  };
}

function planTaskRun(
  id: string,
  issueNumber: number,
  taskKey: string,
  options: { outcome: RunView["outcome"]; costUsd: number },
): SeededRun {
  const run: RunView = {
    id,
    lineId: "implementation-loop",
    lineHash: "hash-impl-loop",
    repo: "github.com/acme/app",
    subjectKey: `backlog:${taskKey}`,
    startItems: {
      repo: {
        kind: "git",
        ref: `github.com/acme/app@lore/implementation-loop/issue-${issueNumber}`,
        by: "lore",
      },
      issue_number: { kind: "value", ref: String(issueNumber), by: "lore" },
    },
    outcome: options.outcome,
    reason: null,
    createdAt: "2026-12-20T01:30:00Z",
    finishedAt: "2026-12-20T01:45:00Z",
  };

  return { run, cost: costRowFor(id, { costUsd: options.costUsd }) };
}

function upkeepRun(
  id: string,
  issueNumber: number,
  prNumber: number,
  costUsd: number,
): SeededRun {
  const run: RunView = {
    id,
    lineId: "implementation-loop",
    lineHash: "hash-impl-loop",
    repo: "github.com/acme/app",
    subjectKey: `pr:github.com/acme/app#${prNumber}`,
    startItems: {
      repo: {
        kind: "git",
        ref: `github.com/acme/app@lore/implementation-loop/issue-${issueNumber}`,
        by: "lore",
      },
      pr_url: {
        kind: "value",
        ref: `https://github.com/acme/app/pull/${prNumber}`,
        by: "lore",
      },
    },
    outcome: "completed",
    reason: null,
    createdAt: "2026-12-20T09:00:00Z",
    finishedAt: "2026-12-20T09:05:00Z",
  };

  return { run, cost: costRowFor(id, { costUsd }) };
}

function reviewRun(id: string, prNumber: number, costUsd: number): SeededRun {
  const run: RunView = {
    id,
    lineId: "code-review",
    lineHash: "hash-code-review",
    repo: "github.com/acme/app",
    subjectKey: `pr:github.com/acme/app#${prNumber}`,
    startItems: {
      repo: { kind: "git", ref: "github.com/acme/app@main", by: "lore" },
      pr_url: {
        kind: "value",
        ref: `https://github.com/acme/app/pull/${prNumber}`,
        by: "lore",
      },
    },
    outcome: "completed",
    reason: null,
    createdAt: "2026-12-20T07:00:00Z",
    finishedAt: "2026-12-20T07:05:00Z",
  };

  return { run, cost: costRowFor(id, { costUsd }) };
}

function costRowFor(
  runId: string,
  options: { costUsd: number | null; visitsMissingCost?: number },
): CostsRow | null {
  if (options.costUsd === null) {
    return null;
  }

  return {
    key: runId,
    costUsd: options.costUsd,
    tokensIn: 1000,
    tokensOut: 200,
    visits: 2,
    visitsMissingCost: options.visitsMissingCost ?? 0,
    unpriced: [],
  };
}

function answerForSeededRuns(runs: readonly SeededRun[]) {
  return (request: FloorRequest) => {
    const parsedUrl = new URL(request.path, "http://floor.test");

    if (parsedUrl.pathname === "/assembly-runs") {
      return {
        items: runs
          .filter((entry) =>
            matchesRunFilter(entry.run, parsedUrl.searchParams),
          )
          .map((entry) => entry.run),
        nextCursor: null,
      };
    }

    if (parsedUrl.pathname === "/station-runs") {
      return { items: [] };
    }

    if (parsedUrl.pathname === "/costs") {
      return {
        items: runs
          .filter((entry) =>
            matchesCostFilter(entry.run, parsedUrl.searchParams),
          )
          .flatMap((entry) => (entry.cost ? [entry.cost] : [])),
      };
    }

    return undefined;
  };
}

function matchesRunFilter(run: RunView, query: URLSearchParams): boolean {
  return [
    matchesStringFilter(run.repo, query.get("repo")),
    matchesStringFilter(run.lineId, query.get("line")),
    matchesStringFilter(run.subjectKey, query.get("subject")),
  ].every(Boolean);
}

function matchesCostFilter(run: RunView, query: URLSearchParams): boolean {
  return [
    matchesStringFilter(run.id, query.get("run")),
    matchesStringFilter(run.repo, query.get("repo")),
    matchesStringFilter(run.lineId, query.get("line")),
  ].every(Boolean);
}

function matchesStringFilter(
  actual: string | null,
  expected: string | null,
): boolean {
  return expected === null || actual === expected;
}
