// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TEST_COMMAND_SETUP_PROMPT } from "@/lib/test-command-setup-prompt";
import OnboardingChecks from "./OnboardingChecks";

afterEach(cleanup);

describe("OnboardingChecks test commands setup", () => {
  it("renders TestCommandsSetup with the copyable setup prompt in the repo onboarding status", () => {
    render(
      <OnboardingChecks
        validation={{
          at: "2026-11-28T10:00:00.000Z",
          webhook: { status: "passed", detail: "Webhook active" },
          roundTrip: { status: "passed", detail: "GitHub reached Lore" },
          ingestion: { status: "passed", detail: "First ingest stored" },
        }}
      />,
    );

    expect(
      screen.getByText("Set up test commands").closest("summary"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        (_content, element) =>
          element?.tagName === "PRE" &&
          element.textContent === TEST_COMMAND_SETUP_PROMPT,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });
});
