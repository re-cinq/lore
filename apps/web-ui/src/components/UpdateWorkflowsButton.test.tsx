// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import UpdateWorkflowsButton from "./UpdateWorkflowsButton";

const press = () =>
  fireEvent.click(screen.getByRole("button", { name: "Update workflows" }));

describe("UpdateWorkflowsButton", () => {
  it("says a pull request will be opened before it is pressed", () => {
    render(<UpdateWorkflowsButton action={vi.fn()} />);

    expect(
      screen.getByText("Opens a pull request with the current Lore workflows."),
    ).toBeInTheDocument();
  });

  it("confirms the request once it was taken, and offers no second press", async () => {
    const action = vi.fn().mockResolvedValue(undefined);

    render(<UpdateWorkflowsButton action={action} />);
    press();

    expect({
      confirmation: (await screen.findByRole("status")).textContent,
      button: screen.queryByRole("button", { name: "Update workflows" }),
      requests: action.mock.calls.length,
    }).toEqual({
      confirmation:
        "Workflow update requested. Lore opens the pull request, usually within a minute.",
      button: null,
      requests: 1,
    });
  });

  it("shows the reason of a refused request and keeps the button", async () => {
    const action = vi.fn().mockResolvedValue({
      error: "acme's GitHub App installation is suspended or uninstalled",
    });

    render(<UpdateWorkflowsButton action={action} />);
    press();

    expect({
      reason: (await screen.findByRole("alert")).textContent,
      button:
        screen.queryByRole("button", { name: "Update workflows" }) !== null,
      confirmation: screen.queryByRole("status"),
    }).toEqual({
      reason: "acme's GitHub App installation is suspended or uninstalled",
      button: true,
      confirmation: null,
    });
  });
});
