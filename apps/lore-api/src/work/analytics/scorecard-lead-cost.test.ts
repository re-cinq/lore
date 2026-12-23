import { describe, expect, it } from "vitest";
import type { CostsRow, RunView } from "@re-cinq/floor-client";
import {
  computeScorecardLeadCost,
  type ScorecardPullRecord,
} from "./scorecard-lead-cost.js";

const NOW = new Date("2026-12-22T12:00:00.000Z");
const QUEUED_AT = "2026-12-20T00:00:00.000Z";

function pull(issue: number, mergedAt: string): ScorecardPullRecord {
  return {
    repo: "acme/app",
    prNumber: 100 + issue,
    branch: `lore/implementation-loop/issue-${issue}`,
    merged: true,
    openedAt: "2026-12-20T00:30:00.000Z",
    mergedAt,
  };
}

describe("Scorecard lead time statistics", () => {
  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-041" })(
    "uses the latest active priority label for queue time, averages the middle pair for the median, and leaves a negative lead time and an unread cost out of the figures but in the items",
    async () => {
      const result = await computeScorecardLeadCost({
        pulls: [
          pull(1, "2026-12-20T00:01:40.000Z"),
          pull(2, "2026-12-20T00:04:20.000Z"),
          pull(3, "2026-12-19T23:00:00.000Z"),
        ],
        now: NOW,
        listIssueEvents: async (_repo, issueNumber) =>
          issueNumber === 2
            ? [
                {
                  event: "labeled",
                  label: "priority:low",
                  createdAt: QUEUED_AT,
                },
                {
                  event: "labeled",
                  label: "priority:high",
                  createdAt: "2026-12-20T00:01:00.000Z",
                },
              ]
            : [
                {
                  event: "labeled",
                  label: "priority:medium",
                  createdAt: QUEUED_AT,
                },
              ],
        runsFor: async () => undefined,
      });

      expect(result.leadTime).toEqual({
        medianSeconds: 150,
        p85Seconds: 200,
        itemCount: 2,
      });
      expect(result.cost).toEqual({ averageUsd: null, itemCount: 0 });
      expect(result.items.map((change) => change.leadTimeSeconds)).toEqual([
        100,
        200,
        null,
      ]);
    },
  );
});

describe("Scorecard lead time and cost refusals", () => {
  const priorityLabel = async () => [
    { event: "labeled", label: "priority:medium", createdAt: QUEUED_AT },
  ];

  function loopRun(id: string, repo: string, issue: number): RunView {
    return {
      id,
      lineId: "implementation-loop",
      lineHash: "hash-impl-loop",
      repo,
      subjectKey: `backlog:ticket-${issue}`,
      startItems: {},
      outcome: "success",
      reason: null,
      createdAt: "2026-12-20T02:00:00Z",
      finishedAt: "2026-12-20T02:10:00Z",
    } as unknown as RunView;
  }

  function costRow(costUsd: number): CostsRow {
    return {
      costUsd,
      visitsMissingCost: 0,
      unpriced: [],
    } as unknown as CostsRow;
  }

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-041" })(
    "counts no lead time and no cost when the issue events and the runs upstream both fail",
    async () => {
      const result = await computeScorecardLeadCost({
        pulls: [pull(1, "2026-12-20T01:00:00.000Z")],
        now: NOW,
        listIssueEvents: async () => {
          throw new Error("GitHub 502");
        },
        runsFor: async () => {
          throw new Error("floor timed out");
        },
      });

      expect(result.leadTime).toEqual({
        medianSeconds: null,
        p85Seconds: null,
        itemCount: 0,
      });
      expect(result.cost).toEqual({ averageUsd: null, itemCount: 0 });
      expect(result.items).toEqual([
        expect.objectContaining({
          issueNumber: 1,
          queuedAt: null,
          leadTimeSeconds: null,
          costUsd: null,
          runIds: [],
        }),
      ]);
    },
  );

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-041" })(
    "counts no cost when the runs upstream answers a cost that is not a number",
    async () => {
      const result = await computeScorecardLeadCost({
        pulls: [pull(1, "2026-12-20T01:00:00.000Z")],
        now: NOW,
        listIssueEvents: priorityLabel,
        runsFor: async () => ({
          every: async () => [loopRun("run-1", "github.com/acme/app", 1)],
          runCost: async () => costRow(Number.NaN),
        }),
      });

      expect(result.cost).toEqual({ averageUsd: null, itemCount: 0 });
      expect(result.items[0]?.costUsd).toBeNull();
    },
  );

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-041" })(
    "omits a merged pull request whose merge time is null and counts no cost when an existing run has no cost row",
    async () => {
      const result = await computeScorecardLeadCost({
        pulls: [
          { ...pull(1, "2026-12-20T01:00:00.000Z"), mergedAt: null },
          pull(2, "2026-12-20T01:00:00.000Z"),
        ],
        now: NOW,
        listIssueEvents: priorityLabel,
        runsFor: async () => ({
          every: async () => [
            loopRun("run-1", "github.com/acme/app", 1),
            loopRun("run-2", "github.com/acme/app", 2),
          ],
          runCost: async () => null,
        }),
      });

      expect(result.cost).toEqual({ averageUsd: null, itemCount: 0 });
      expect(result.items).toEqual([
        expect.objectContaining({
          issueNumber: 2,
          leadTimeSeconds: 3600,
          costUsd: null,
          runIds: ["run-2"],
        }),
      ]);
    },
  );

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-041" })(
    "does not charge a ticket for another repository's run keyed on the same issue number",
    async () => {
      const result = await computeScorecardLeadCost({
        pulls: [pull(1, "2026-12-20T01:00:00.000Z")],
        now: NOW,
        listIssueEvents: priorityLabel,
        runsFor: async () => ({
          every: async () => [loopRun("run-other", "github.com/other/app", 1)],
          runCost: async () => costRow(50),
        }),
      });

      expect(result.cost).toEqual({ averageUsd: null, itemCount: 0 });
      expect(result.items[0]).toEqual(
        expect.objectContaining({ costUsd: null, runIds: [] }),
      );
    },
  );

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-041" })(
    "leaves out a pull request whose merge time is not a date and counts no lead time for one whose open time is not a date",
    async () => {
      const result = await computeScorecardLeadCost({
        pulls: [
          pull(1, "not-a-date"),
          { ...pull(2, "2026-12-20T01:00:00.000Z"), openedAt: "garbage" },
        ],
        now: NOW,
        listIssueEvents: priorityLabel,
        runsFor: async () => undefined,
      });

      expect(result.items.map((change) => change.issueNumber)).toEqual([2]);
      expect(result.items[0]).toEqual(
        expect.objectContaining({ queuedAt: null, leadTimeSeconds: null }),
      );
      expect(result.leadTime.itemCount).toBe(0);
    },
  );

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-041" })(
    "ignores a priority label whose time is not a date and a pull request merged after now",
    async () => {
      const result = await computeScorecardLeadCost({
        pulls: [
          pull(1, "2026-12-20T01:00:00.000Z"),
          pull(2, "2026-12-23T00:00:00.000Z"),
        ],
        now: NOW,
        listIssueEvents: async () => [
          { event: "labeled", label: "priority:high", createdAt: "yesterday" },
        ],
        runsFor: async () => undefined,
      });

      expect(result.items.map((change) => change.issueNumber)).toEqual([1]);
      expect(result.items[0]?.leadTimeSeconds).toBeNull();
      expect(result.leadTime.itemCount).toBe(0);
    },
  );

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-041" })(
    "memoizes runsFor and run listing once per repository across multiple merged pull requests",
    async () => {
      const runsForCalls: string[] = [];
      const everyCalls: string[] = [];
      const result = await computeScorecardLeadCost({
        pulls: [
          pull(1, "2026-12-20T01:00:00.000Z"),
          pull(2, "2026-12-20T02:00:00.000Z"),
          { ...pull(1, "2026-12-20T03:00:00.000Z"), repo: "acme/web" },
          { ...pull(2, "2026-12-20T04:00:00.000Z"), repo: "acme/web" },
        ],
        now: NOW,
        listIssueEvents: priorityLabel,
        runsFor: async (repo) => {
          runsForCalls.push(repo);

          return {
            every: async () => {
              everyCalls.push(repo);

              return [
                loopRun(`${repo}-1`, `github.com/${repo}`, 1),
                loopRun(`${repo}-2`, `github.com/${repo}`, 2),
              ];
            },
            runCost: async (runId) => costRow(runId.endsWith("-1") ? 2 : 6),
          };
        },
      });

      expect(runsForCalls).toEqual(["acme/app", "acme/web"]);
      expect(everyCalls).toEqual(["acme/app", "acme/web"]);
      expect(result.cost).toEqual({ averageUsd: 4, itemCount: 4 });
    },
  );
});
