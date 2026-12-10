// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import SpecListView from "./SpecListView";

afterEach(cleanup);

function expectCopyableSetupPrompt() {
  expect(
    screen.getByText("Set up test commands").closest("summary"),
  ).toBeInTheDocument();
  expect(screen.getByText("list", { selector: "strong" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
}

describe("SpecListView test commands setup", () => {
  it("renders TestCommandsSetup with the copyable setup prompt on the repo specs view", () => {
    render(
      <SpecListView
        owner="re-cinq"
        repo="lore"
        specs={[
          {
            filePath: "specs/project-test-interface/spec.md",
            title: "Project Test Interface",
            description: "Test command manifest and setup prompt",
            coverage: { testable: 2, covered: 1, ratio: 0.5 },
          },
        ]}
      />,
    );

    expectCopyableSetupPrompt();
  });

  it("renders TestCommandsSetup with the copyable setup prompt when the repo has no specs", () => {
    render(<SpecListView owner="re-cinq" repo="lore" specs={[]} />);

    expectCopyableSetupPrompt();
  });
});
