// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import SpecDetails, { type StatementInfo } from "./SpecDetails";

const REPO = "re-cinq/lore";

const untestedStatement = (ordinal: number, text: string): StatementInfo => ({
  ordinal,
  text,
  kind: "list-item",
  state: "untested",
  category: null,
  testLinks: [],
});

const violatedStatement = (ordinal: number, text: string): StatementInfo => ({
  ...untestedStatement(ordinal, text),
  violated: true,
});

describe("SpecDetails untested statement hover popover", () => {
  it("renders no hover popover for non-violated untested statements while keeping the violated popover", () => {
    const md = `## Acceptance Criteria

- First untested requirement.
- Second untested requirement.
- Third violated untested requirement.
`;
    const statements: StatementInfo[] = [
      untestedStatement(0, "First untested requirement."),
      {
        ...untestedStatement(1, "Second untested requirement."),
        violated: false,
      },
      violatedStatement(2, "Third violated untested requirement."),
    ];

    const { container } = render(
      <SpecDetails repo={REPO} content={md} statements={statements} />,
    );

    fireEvent.mouseOver(container.querySelector('mark[data-ordinal="0"]')!);
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.mouseOver(container.querySelector('mark[data-ordinal="1"]')!);
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.mouseOver(container.querySelector('mark[data-ordinal="2"]')!);
    expect(screen.getByRole("tooltip").textContent).toMatch(/violated/i);
  });
});
