import { describe, expect, it } from "vitest";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { recordedFloor } from "@re-cinq/lore-shared/floor/recorded-floor.js";
import { FloorRunReader } from "./floor-run-reader.js";
import type { AssemblyRunSummary } from "@re-cinq/lore-shared/project/assembly-runs/assembly-runs-port.js";
import { FloorRunRows, floorEnrichmentOf } from "./floor-run-rows.js";
import {
  FLOOR_RUN,
  floorWithOneRun,
  floorWithRunPage,
  PR_URL,
} from "./floor-run.fixtures.js";
import type { RunView } from "@re-cinq/floor-client";
import type { FloorRequest } from "@re-cinq/lore-shared/floor/recorded-floor.js";

describe("FloorRunRows", () => {
  it("answers a page of runs as wire rows with the pull request, cost, pipeline and next cursor", async () => {
    const reader = new FloorRunReader(recordedFloor(floorWithRunPage).floor);

    expect(await new FloorRunRows(reader).page({})).toMatchObject({
      runs: [
        {
          id: "run-1",
          blueprint_name: "code-review",
          engine: "floor",
          status: "running",
          pr_url: PR_URL,
          cost_usd: 0.42,
          pipeline: [
            { node_id: "review", state: "running" },
            { node_id: "done", state: "pending" },
          ],
        },
      ],
      next_cursor: "cursor-2",
    });
  });

  it("answers the queued run-queued and the running run-1 with their start items, and no finished run, for an open page", async () => {
    const queued: RunView = {
      ...FLOOR_RUN,
      id: "run-queued",
      startItems: {
        task_id: { kind: "value", ref: "task-7", by: "lore" },
        repo: {
          kind: "git",
          ref: "github.com/re-cinq/lore@main",
          by: "lore",
          sha: "abc123",
        },
      },
    };
    const finished: RunView = {
      ...FLOOR_RUN,
      id: "run-done",
      outcome: "success",
      finishedAt: "2026-09-30T09:30:00.000Z",
    };
    const floorWithOpenRuns = (request: FloorRequest): unknown => {
      const url = new URL(request.path, "http://floor.test");

      if (url.pathname === "/costs") {
        return { items: [] };
      }

      if (url.pathname === "/station-runs") {
        return url.searchParams.get("run") === "run-1"
          ? floorWithOneRun({ ...request, path: "/station-runs?run=run-1" })
          : { items: [] };
      }

      return url.pathname === "/assembly-runs"
        ? {
            items:
              url.searchParams.get("open") === "true"
                ? [FLOOR_RUN, queued]
                : [finished],
            nextCursor: null,
          }
        : floorWithOneRun(request);
    };
    const reader = new FloorRunReader(recordedFloor(floorWithOpenRuns).floor);
    const page = await new FloorRunRows(reader).page({ open: true });

    expect(
      page.runs.map(({ id, status, startItems }) => ({
        id,
        status,
        startItems,
      })),
    ).toEqual([
      { id: "run-1", status: "running", startItems: FLOOR_RUN.startItems },
      { id: "run-queued", status: "queued", startItems: queued.startItems },
    ]);
  });

  it("answers the same page with no cost and no request for costs when the reader has no use for them", async () => {
    const recorded = recordedFloor(floorWithRunPage);
    const reader = new FloorRunReader(recorded.floor);
    const page = await new FloorRunRows(reader).pageWithoutCost({});

    expect({
      ids: page.runs.map((run) => [run.id, run.cost_usd]),
      costRequests: recorded.requests.filter((r) =>
        r.path.startsWith("/costs"),
      ),
    }).toEqual({ ids: [["run-1", null]], costRequests: [] });
  });
});

const PLANNING_RUN: AssemblyRunSummary = {
  id: "run-plan",
  blueprintName: "feature-planning",
  taskId: null,
  repo: "re-cinq/lore",
  branch: null,
  subjectKey: "plan_id:p1",
  args: { engine: "floor" },
  status: "running",
  outcome: null,
  reason: null,
  blueprintHash: "hash-1",
  resumedFromRunId: null,
  resumedFromNodeId: null,
  inheritedNodeCount: 0,
  createdAt: new Date("2026-10-05T10:00:00.000Z"),
  startedAt: new Date("2026-10-05T10:00:00.000Z"),
  finishedAt: null,
};

describe("floorEnrichmentOf", () => {
  it("answers issue 42 of re-cinq/lore from the run's story_issue start item", () => {
    const run = { ...PLANNING_RUN, args: { story_issue: "42" } };

    expect(floorEnrichmentOf(run, undefined)).toMatchObject({
      issue_url: "https://github.com/re-cinq/lore/issues/42",
      issue_number: 42,
    });
  });

  it("answers pull request 2629 and issue 2349 from the run's task when its start items name none", () => {
    const task = {
      pr_url: "https://github.com/re-cinq/lore/pull/2629",
      task_pr_number: 2629,
      issue_url: "https://github.com/re-cinq/lore/issues/2349",
      issue_number: 2349,
      created_by: "implementation-loop",
      cost_usd: null,
    };

    expect(floorEnrichmentOf(PLANNING_RUN, 7.49, task)).toEqual({
      ...task,
      cost_usd: 7.49,
    });
  });

  it("answers no issue when the run names none", () => {
    expect(floorEnrichmentOf(PLANNING_RUN, undefined)).toMatchObject({
      issue_url: null,
      issue_number: null,
    });
  });
});

describe("FloorRunRows when the floor cannot sum the page's costs", () => {
  it("answers run-1 with no cost instead of failing the page when the cost summary times out", async () => {
    const reader = new FloorRunReader(
      recordedFloor((request) => {
        enforceTrue(
          !request.path.startsWith("/costs"),
          Error,
          "The operation was aborted due to timeout",
        );

        return floorWithRunPage(request);
      }).floor,
    );
    const page = await new FloorRunRows(reader).page({});

    expect(page.runs.map((run) => [run.id, run.cost_usd])).toEqual([
      ["run-1", null],
    ]);
  });
});
