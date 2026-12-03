// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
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

const twoStationLine: AssemblyLineDefinition = {
  name: "two-stations",
  description: "Write, then review.",
  version: 1,
  entry: "write",
  exit: "done",
  nodes: [
    { id: "write", type: "agent" },
    { id: "review", type: "agent" },
  ],
  edges: [{ from: "write", to: "review", on: "success" }],
};

const sectionProps = {
  chipState: "ended" as const,
  runOutcome: "success",
  reason: null,
  floorDefinition: twoStationLine,
  floorRun: undefined,
  floorWaiting: undefined,
  onSelectNode: () => {},
  selectedNodeId: null,
  hasRunData: true,
  maximized: false,
  onToggleMaximized: () => {},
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
        maximized={false}
        onToggleMaximized={() => {}}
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
        maximized={false}
        onToggleMaximized={() => {}}
      />,
    );

    expect(
      screen.getByText("No assembly-line graph to show for this run."),
    ).toBeInTheDocument();
  });

  it("draws the graph in the maximized frame when maximized", () => {
    render(<RunGraphSection {...sectionProps} maximized />);

    expect(
      screen.getByRole("button", { name: "Restore graph" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("run-graph-frame")).toHaveAttribute(
      "data-maximized",
      "true",
    );
  });

  it("calls onToggleMaximized when Maximize graph is clicked", () => {
    const clicks: string[] = [];

    render(
      <RunGraphSection
        {...sectionProps}
        onToggleMaximized={() => clicks.push("toggled")}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Maximize graph" }));

    expect(clicks).toEqual(["toggled"]);
  });

  it("shows no Maximize graph button when there is no graph to draw", () => {
    render(<RunGraphSection {...sectionProps} floorDefinition={null} />);

    expect(
      screen.queryByRole("button", { name: "Maximize graph" }),
    ).not.toBeInTheDocument();
  });

  it("shows no Maximize graph button when the definition has no nodes", () => {
    render(
      <RunGraphSection
        {...sectionProps}
        floorDefinition={emptyDefinition}
        hasRunData={false}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Maximize graph" }),
    ).not.toBeInTheDocument();
  });

  it("calls onToggleMaximized when Restore graph is clicked", () => {
    const clicks: string[] = [];

    render(
      <RunGraphSection
        {...sectionProps}
        maximized
        onToggleMaximized={() => clicks.push("toggled")}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Restore graph" }));

    expect(clicks).toEqual(["toggled"]);
  });

  it("draws the Maximize graph button right after the chip, in the same row", () => {
    render(<RunGraphSection {...sectionProps} />);
    const chip = screen.getByRole("status");

    expect(chip.nextElementSibling).toBe(
      screen.getByRole("button", { name: "Maximize graph" }),
    );
  });
});
