// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import OnboardingChecks from "./OnboardingChecks";

describe("OnboardingChecks", () => {
  it("lists the webhook passed, the round trip failed on a certificate and ingestion waiting", () => {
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

    expect(
      screen.getAllByRole("listitem").map((row) => row.textContent),
    ).toEqual([
      "Webhook: passed. Lore's webhook is in place (hook 7)",
      "GitHub reaches Lore: failed. GitHub cannot reach lore.example.com: unable to verify the first certificate",
      "First ingest stored: waiting. Waiting for lore-ingest.yml to store their first records",
    ]);
  });
});
