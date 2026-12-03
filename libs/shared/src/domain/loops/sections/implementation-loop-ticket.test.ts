import { describe, it, expect } from "vitest";
import { pipelineOf } from "./implementation-loop-ticket.js";

describe("pipelineOf", () => {
  const run = {
    id: "run-1",
    task_id: "task-1",
    status: "running",
    reason: null,
    graph: {
      nodes: [
        { id: "implement", type: "agent" },
        { id: "await-pr", type: "pr_review" },
      ],
    },
  };

  it("shows an open pr_review row as waiting and takes the latest iteration", () => {
    expect(
      pipelineOf(run, [
        {
          assembly_run_id: "run-1",
          node_id: "implement",
          iteration: 1,
          outcome: "failed",
        },
        {
          assembly_run_id: "run-1",
          node_id: "implement",
          iteration: 2,
          outcome: "success",
        },
        {
          assembly_run_id: "run-1",
          node_id: "await-pr",
          iteration: 1,
          outcome: null,
        },
        {
          assembly_run_id: "other-run",
          node_id: "implement",
          iteration: 9,
          outcome: "failed",
        },
      ]),
    ).toEqual([
      { node_id: "implement", state: "success" },
      { node_id: "await-pr", state: "waiting" },
    ]);
  });

  it("is null when the run or its graph is missing", () => {
    expect(pipelineOf(undefined, [])).toBeNull();
    expect(pipelineOf({ ...run, graph: null }, [])).toBeNull();
  });

  it("keeps the higher iteration when a lower one arrives after it", () => {
    expect(
      pipelineOf(run, [
        {
          assembly_run_id: "run-1",
          node_id: "implement",
          iteration: 2,
          outcome: "success",
        },
        {
          assembly_run_id: "run-1",
          node_id: "implement",
          iteration: 1,
          outcome: "failed",
        },
      ]),
    ).toEqual([
      { node_id: "implement", state: "success" },
      { node_id: "await-pr", state: "pending" },
    ]);
  });
});
