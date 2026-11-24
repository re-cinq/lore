import { describe, it, expect } from "vitest";
import {
  floorLineOf,
  liveVisitsOf,
  visitsOf,
  waitingOf,
} from "./floor-graph-line";
import type { AssemblyLineDefinition } from "@/lib/assembly-line-definition";
import type { AssemblyRunNode } from "@/lib/assembly-run-rows";

const mixedLine: AssemblyLineDefinition = {
  name: "mixed",
  description: "One agent, one human, one service.",
  version: 1,
  entry: "write",
  exit: "check",
  nodes: [
    { id: "write", type: "agent" },
    { id: "merged", type: "pr_review" },
    { id: "check", type: "validate" },
  ],
  edges: [
    { from: "write", to: "merged", on: "success" },
    { from: "merged", to: "check", on: "success" },
  ],
};

describe("floorLineOf", () => {
  it("maps agent to agent, pr_review to human and validate to service", () => {
    const nodes = floorLineOf(mixedLine).nodes.map(({ id, type }) => ({
      id,
      type,
    }));

    expect(nodes).toEqual([
      { id: "write", type: "agent" },
      { id: "merged", type: "human" },
      { id: "check", type: "service" },
    ]);
  });
});

describe("visitsOf", () => {
  it("closes a row with an outcome and opens a row without one", () => {
    const rows: AssemblyRunNode[] = [
      {
        nodeId: "review",
        iteration: 1,
        outcome: "failed",
        agentCrName: null,
        commitSha: null,
        durationSeconds: null,
      },
      {
        nodeId: "review",
        iteration: 2,
        outcome: null,
        agentCrName: null,
        commitSha: null,
        durationSeconds: null,
      },
    ];

    expect(visitsOf(rows)).toEqual([
      { nodeId: "review", iteration: 1, outcome: "failed", open: false },
      { nodeId: "review", iteration: 2, open: true },
    ]);
  });
});

describe("liveVisitsOf", () => {
  it("adds review iteration 2 as an open visit when the live state has it running before its row arrives", () => {
    const rows: AssemblyRunNode[] = [
      {
        nodeId: "review",
        iteration: 1,
        outcome: "failed",
        agentCrName: null,
        commitSha: null,
        durationSeconds: null,
      },
    ];
    const nodeStates = {
      review: {
        status: "running" as const,
        iteration: 2,
        transcript: [],
        droppedCount: 0,
      },
    };

    expect(liveVisitsOf(rows, nodeStates)).toEqual([
      { nodeId: "review", iteration: 1, outcome: "failed", open: false },
      { nodeId: "review", iteration: 2, open: true },
    ]);
  });
});

describe("waitingOf", () => {
  it("names merged Waiting for the spec PR and approve Waiting for you, and leaves the agent write out", () => {
    const line: AssemblyLineDefinition = {
      name: "planning",
      description: "Write, approve, merge.",
      version: 1,
      entry: "write",
      exit: "merged",
      nodes: [
        { id: "write", type: "agent" },
        { id: "approve", type: "feature_review" },
        { id: "merged", type: "pr_review" },
      ],
      edges: [],
    };

    expect(waitingOf(line)).toEqual({
      approve: "Waiting for you",
      merged: "Waiting for the spec PR",
    });
  });
});
