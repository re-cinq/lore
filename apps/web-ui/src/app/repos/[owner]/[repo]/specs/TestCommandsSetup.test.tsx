// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import TestCommandsSetup from "./TestCommandsSetup";
import { TEST_COMMAND_SETUP_PROMPT } from "@/lib/test-command-setup-prompt";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("TestCommandsSetup", () => {
  it("renders the setup prompt as markdown: two numbered commands with list and run in bold and no raw asterisks", () => {
    const { container } = render(<TestCommandsSetup />);

    expect({
      commands: container.querySelectorAll("ol > li").length,
      bold: Array.from(
        container.querySelectorAll("ol > li > strong:first-of-type"),
      ).map((element) => element.textContent),
      rawAsterisks: container.textContent?.includes("**"),
      closingInsideList: container
        .querySelector("ol")
        ?.textContent.includes("Add any thin wrapper scripts"),
    }).toEqual({
      commands: 2,
      bold: ["list", "run"],
      rawAsterisks: false,
      closingInsideList: false,
    });
  });

  it('renders "Set up test commands" as the collapsible card summary', () => {
    const { container } = render(<TestCommandsSetup />);

    expect(
      screen.getByText("Set up test commands").closest("summary"),
    ).not.toBeNull();
    expect(container.querySelector("details")?.open).toBe(false);
  });

  it("copies the full setup prompt to the clipboard on Copy click", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);

    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    render(<TestCommandsSetup />);

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(TEST_COMMAND_SETUP_PROMPT),
    );
  });

  it("copies the full setup prompt to the clipboard on Copy as Markdown from the right-click menu", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);

    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    const { container } = render(<TestCommandsSetup />);

    fireEvent.contextMenu(container.querySelector("ol") as Element);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy as Markdown" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(TEST_COMMAND_SETUP_PROMPT),
    );
  });
});
