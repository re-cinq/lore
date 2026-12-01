// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import type { AssemblyLineDefinition } from "@re-cinq/floor-graph";
import { RunGraphSection } from "./RunGraphSection";

const emptyDefinition: AssemblyLineDefinition = {
  name: "empty",
  description: "empty definition",
  version: 1,
  entry: "start",
  exit: "end",
  nodes: [],
  edges: [],
};

describe("RunGraphSection", () => {
  it("renders the explicit empty state instead of RunGraphView when floorDefinition has no nodes", () => {
    render(
      <RunGraphSection
        chipState="ended"
        runOutcome="cancelled"
        reason={null}
        floorDefinition={emptyDefinition}
        floorRun={undefined}
        floorWaiting={undefined}
        onSelectNode={() => {}}
        selectedNodeId={null}
        hasRunData={false}
      />,
    );

    expect(
      screen.getByText("No assembly-line graph to show for this run."),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("This assembly line has no nodes to draw."),
    ).not.toBeInTheDocument();
  });

  it("says there is no assembly-line graph to show when floorDefinition is null", () => {
    render(
      <RunGraphSection
        chipState="ended"
        runOutcome="failed"
        reason={null}
        floorDefinition={null}
        floorRun={undefined}
        floorWaiting={undefined}
        onSelectNode={() => {}}
        selectedNodeId={null}
        hasRunData={false}
      />,
    );

    expect(
      screen.getByText("No assembly-line graph to show for this run."),
    ).toBeInTheDocument();
  });
});
