// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import OnboardingChecks from "./OnboardingChecks";

describe("OnboardingChecks", () => {
  it("shows a passed pill for the webhook, a failed pill for the round trip and a waiting pill for ingestion, each beside its name and detail", () => {
    render(
      <OnboardingChecks
        validation={{
          at: "2026-11-28T10:00:00.000Z",
          webhook: {
            status: "passed",
            detail: "Lore's webhook is in place (hook 7)",
          },
          roundTrip: {
            status: "failed",
            detail:
              "GitHub cannot reach lore.example.com: unable to verify the first certificate",
          },
          ingestion: {
            status: "waiting",
            detail: "Waiting for lore-ingest.yml to store their first records",
          },
        }}
      />,
    );

    const checks = screen.getByRole("list", { name: "Onboarding checks" });
    const rows = within(checks)
      .getAllByRole("listitem")
      .map((row) => {
        const [status, name, detail] = Array.from(row.children).map(
          (part) => part.textContent,
        );

        return { status, name, detail };
      });

    expect(rows).toEqual([
      {
        status: "passed",
        name: "Webhook",
        detail: "Lore's webhook is in place (hook 7)",
      },
      {
        status: "failed",
        name: "GitHub reaches Lore",
        detail:
          "GitHub cannot reach lore.example.com: unable to verify the first certificate",
      },
      {
        status: "waiting",
        name: "First ingest stored",
        detail: "Waiting for lore-ingest.yml to store their first records",
      },
    ]);
  });
});
