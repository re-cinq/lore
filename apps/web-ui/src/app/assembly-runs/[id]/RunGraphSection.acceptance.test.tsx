// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AssemblyLineDefinition } from "@re-cinq/floor-graph";
import type { AssemblyLineDefinition as LoreLine } from "@/lib/assembly-line-definition";
import type { AssemblyRunNode } from "@/lib/assembly-run-rows";
import { RunGraphSection } from "./RunGraphSection";
import { floorLineOf, visitsOf } from "./floor-graph-line";
import styles from "./RunVisualizationPanel.module.css";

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

  it("makes the graph's canvas as tall as its drawing on the page", async () => {
    const { container } = render(<RunGraphSection {...sectionProps} />);

    await waitFor(
      () =>
        expect(Number.parseFloat(canvasHeightOf(container) ?? "")).toBeCloseTo(
          drawingHeightOf(container),
          1,
        ),
      { timeout: 10000 },
    );
  }, 15000);

  it("leaves the maximized graph's canvas as tall as the window lets it", async () => {
    const { container } = render(
      <RunGraphSection {...sectionProps} maximized />,
    );

    await waitFor(
      () =>
        expect({
          drawn: container.querySelector("svg[role='img']") !== null,
          canvasHeight: canvasHeightOf(container),
        }).toEqual({ drawn: true, canvasHeight: "" }),
      { timeout: 10000 },
    );
  }, 15000);

  it("draws the graph on the page in the frame the stylesheet caps at 80vh", () => {
    render(<RunGraphSection {...sectionProps} />);

    expect(screen.getByTestId("run-graph-frame")).toHaveClass(
      styles.graphFrame,
    );
  });

  it("caps the page's graph frame at 80vh in the stylesheet", () => {
    expect(declarationOfRule("graphFrame", "max-height")).toBe("80vh");
  });

  it("fixes the maximized frame over the window, inset by --space-4, in the stylesheet", () => {
    expect({
      position: declarationOfRule("graphMaximized", "position"),
      inset: declarationOfRule("graphMaximized", "inset"),
    }).toEqual({ position: "fixed", inset: "var(--space-4)" });
  });

  it("puts no height cap on the maximized frame in the stylesheet", () => {
    expect(declarationOfRule("graphMaximized", "max-height")).toBeUndefined();
  });

  it("leaves the maximized graph out of the capped page frame", () => {
    render(<RunGraphSection {...sectionProps} maximized />);

    expect(screen.getByTestId("run-graph-frame")).not.toHaveClass(
      styles.graphFrame,
    );
  });
});

describe("RunGraphSection station visits", () => {
  const loreLine: LoreLine = {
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

  it("reads a station with one closed visit as 'agent' without a visit count or open marker and strokes its border with --success", async () => {
    const singleClosedRows = visitRows([
      { nodeId: "write", iteration: 1, outcome: "success" },
    ]);

    render(
      <RunGraphSection
        {...sectionProps}
        floorDefinition={floorLineOf(loreLine)}
        floorRun={{ visits: visitsOf(singleClosedRows) }}
      />,
    );
    const station = await screen.findByRole("button", { name: /^write,/ });

    expect({
      subtitle: stationSubtitleOf(station),
      outcome: station.getAttribute("data-outcome"),
      borderStroke: stationBorderStrokeOf(station),
    }).toEqual({
      subtitle: "agent",
      outcome: "success",
      borderStroke: "var(--success)",
    });
  });

  it("reads a station on its first open visit as 'agent · open' without a visit count and keeps its family border", async () => {
    const singleOpenRows = visitRows([
      { nodeId: "write", iteration: 1, outcome: null },
    ]);

    render(
      <RunGraphSection
        {...sectionProps}
        floorDefinition={floorLineOf(loreLine)}
        floorRun={{ visits: visitsOf(singleOpenRows) }}
      />,
    );
    const station = await screen.findByRole("button", { name: /^write,/ });

    expect({
      subtitle: stationSubtitleOf(station),
      outcome: station.getAttribute("data-outcome"),
      borderStroke: stationBorderStrokeOf(station),
    }).toEqual({
      subtitle: "agent · open",
      outcome: null,
      borderStroke: "url(#rgv-agent-border)",
    });
  });

  it("reads a station with two closed visits as 'agent · 2 visits' without '· open' and strokes its border with --danger from its last closed outcome", async () => {
    const twoClosedRows = visitRows([
      { nodeId: "write", iteration: 1, outcome: "success" },
      { nodeId: "write", iteration: 2, outcome: "failed" },
    ]);

    render(
      <RunGraphSection
        {...sectionProps}
        floorDefinition={floorLineOf(loreLine)}
        floorRun={{ visits: visitsOf(twoClosedRows) }}
      />,
    );
    const station = await screen.findByRole("button", { name: /^write,/ });

    expect({
      subtitle: stationSubtitleOf(station),
      outcome: station.getAttribute("data-outcome"),
      borderStroke: stationBorderStrokeOf(station),
    }).toEqual({
      subtitle: "agent · 2 visits",
      outcome: "failed",
      borderStroke: "var(--danger)",
    });
  });

  it("reads a station with two closed visits and one open as 'agent · 3 visits · open' and strokes its border with --success from its last closed outcome", async () => {
    const revisitedRows = visitRows([
      { nodeId: "write", iteration: 1, outcome: "changes_requested" },
      { nodeId: "write", iteration: 2, outcome: "success" },
      { nodeId: "write", iteration: 3, outcome: null },
    ]);

    render(
      <RunGraphSection
        {...sectionProps}
        floorDefinition={floorLineOf(loreLine)}
        floorRun={{ visits: visitsOf(revisitedRows) }}
      />,
    );
    const station = await screen.findByRole("button", { name: /^write,/ });

    expect({
      subtitle: stationSubtitleOf(station),
      outcome: station.getAttribute("data-outcome"),
      borderStroke: stationBorderStrokeOf(station),
    }).toEqual({
      subtitle: "agent · 3 visits · open",
      outcome: "success",
      borderStroke: "var(--success)",
    });
  });

  it("presses only the selected station", async () => {
    render(<RunGraphSection {...sectionProps} selectedNodeId="review" />);
    const selected = await screen.findByRole("button", { name: /^review,/ });
    const other = await screen.findByRole("button", { name: /^write,/ });

    expect(selected).toHaveAttribute("aria-pressed", "true");
    expect(other).toHaveAttribute("aria-pressed", "false");
  });
});

function canvasHeightOf(container: HTMLElement) {
  const canvas = container.querySelector<HTMLElement>("[data-graph-canvas]");

  return canvas?.style.height;
}

function drawingHeightOf(container: HTMLElement) {
  const drawing = container.querySelector("svg[role='img']");

  return Number(drawing?.getAttribute("height"));
}

function declarationOfRule(className: string, property: string) {
  return stylesheetRules(
    path.join(__dirname, "RunVisualizationPanel.module.css"),
  )
    .filter(({ selectors }) => selectors.includes(`.${className}`))
    .map(({ body }) => propertyValueOf(body, property))
    .find(Boolean);
}

function visitRows(
  entries: ReadonlyArray<{
    nodeId: string;
    iteration: number;
    outcome: string | null;
  }>,
): AssemblyRunNode[] {
  return entries.map((entry) => ({
    ...entry,
    agentCrName: null,
    commitSha: null,
    durationSeconds: null,
  }));
}

function stationSubtitleOf(station: HTMLElement) {
  const [, subtitle] = [...station.children].filter(
    (child) => child.tagName.toLowerCase() === "text",
  );

  return subtitle?.textContent;
}

function stationBorderStrokeOf(station: HTMLElement) {
  const box = normalizedStationBox(station);

  if (!box) {
    return undefined;
  }

  return stylesheetRules(floorGraphStylesheetPath())
    .map(({ selectors, body }) => ({
      selectors,
      stroke: propertyValueOf(body, "stroke"),
    }))
    .filter(
      ({ selectors, stroke }) =>
        Boolean(stroke) &&
        selectors.some((selector) => matchesSelector(box, selector)),
    )
    .map(({ stroke }) => stroke)
    .at(-1);
}

function normalizedStationBox(station: HTMLElement) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");

  svg.innerHTML = station.outerHTML;

  for (const element of svg.querySelectorAll("[class]")) {
    element.setAttribute(
      "class",
      moduleClassNames(element.getAttribute("class") ?? ""),
    );
  }

  return [...(svg.firstElementChild?.children ?? [])].find(
    (child) => child.tagName.toLowerCase() === "rect",
  );
}

function moduleClassNames(classAttribute: string) {
  return classAttribute
    .split(/\s+/)
    .map((classToken) => classToken.replace(/^_(.+)_[a-z0-9]+$/i, "$1"))
    .join(" ");
}

function floorGraphStylesheetPath() {
  const entryPath = createRequire(import.meta.url).resolve(
    "@re-cinq/floor-graph",
  );

  return path.join(path.dirname(entryPath), "run-graph.module.css");
}

function stylesheetRules(stylesheetPath: string) {
  const stylesheet = readFileSync(stylesheetPath, "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );

  return [...stylesheet.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(
    ([, selectorList, body]) => ({
      selectors: selectorList.split(",").map((selector) => selector.trim()),
      body,
    }),
  );
}

function propertyValueOf(body: string, property: string) {
  return body.match(new RegExp(`(^|\\s)${property}:\\s*([^;]+);`))?.[2];
}

function matchesSelector(element: Element, selector: string) {
  try {
    return element.matches(selector);
  } catch {
    return false;
  }
}
