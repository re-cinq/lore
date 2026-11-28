import { describe, it, expect } from "vitest";
import {
  roundTripCheck,
  validationOf,
  webhookCheck,
  type StoredValidation,
} from "./onboarding-validation.js";

const HOST = "lore.example.com";
const AT = "2026-11-28T10:00:00.000Z";

function stored(
  started: string[],
  gaps: StoredValidation["ingest"]["gaps"] = [],
): StoredValidation {
  return {
    at: AT,
    webhook: {
      status: "passed",
      detail: "Lore's webhook is in place (hook 7)",
    },
    roundTrip: {
      status: "passed",
      detail: `GitHub delivered the ping to ${HOST} (HTTP 200)`,
    },
    ingest: { started, gaps },
  };
}

describe("webhookCheck", () => {
  it("passes for hook 7 created on the repository", () => {
    expect(webhookCheck({ ok: true, hookId: 7, created: true })).toEqual({
      status: "passed",
      detail: "Lore's webhook was created (hook 7)",
    });
  });

  it("fails naming app_no_webhook_permission when the App cannot manage hooks", () => {
    expect(
      webhookCheck({ ok: false, reason: "app_no_webhook_permission" }),
    ).toEqual({
      status: "failed",
      detail: "The webhook could not be set: app_no_webhook_permission",
    });
  });
});

describe("roundTripCheck", () => {
  it("passes when GitHub delivered the ping with HTTP 200", () => {
    expect(roundTripCheck({ statusCode: 200, status: "OK" }, HOST)).toEqual({
      status: "passed",
      detail: `GitHub delivered the ping to ${HOST} (HTTP 200)`,
    });
  });

  it("fails with what GitHub saw when the ping's delivery has status 0 and a TLS error", () => {
    expect(
      roundTripCheck(
        { statusCode: 0, status: "unable to verify the first certificate" },
        HOST,
      ),
    ).toEqual({
      status: "failed",
      detail: `GitHub cannot reach ${HOST}: unable to verify the first certificate`,
    });
  });

  it("fails saying it timed out when no delivery of the ping appeared within a minute", () => {
    expect(roundTripCheck(null, HOST)).toEqual({
      status: "failed",
      detail: `GitHub cannot reach ${HOST}: no delivery of the ping appeared within a minute`,
    });
  });
});

describe("validationOf", () => {
  it("passes ingestion when the repository's last ingest at 10:20 came after onboarding at 10:00", () => {
    expect(
      validationOf(
        stored(["lore-ingest.yml"]),
        new Date("2026-11-28T10:20:00Z"),
        new Date("2026-11-28T10:30:00Z"),
      ).ingestion,
    ).toEqual({
      status: "passed",
      detail: "The first ingest stored records at 2026-11-28T10:20:00.000Z",
    });
  });

  it("waits for the first ingest half an hour after onboarding when nothing is stored yet", () => {
    expect(
      validationOf(
        stored(["lore-ingest.yml", "lore-tests.yml"]),
        null,
        new Date("2026-11-28T10:30:00Z"),
      ).ingestion,
    ).toEqual({
      status: "waiting",
      detail:
        "Waiting for lore-ingest.yml, lore-tests.yml to store their first records",
    });
  });

  it("fails ingestion three hours after onboarding when nothing is stored, naming the workflows to look at", () => {
    expect(
      validationOf(
        stored(["lore-ingest.yml"]),
        null,
        new Date("2026-11-28T13:00:00Z"),
      ).ingestion,
    ).toEqual({
      status: "failed",
      detail:
        "No ingest stored a record within 2 hours of onboarding: look at the runs of lore-ingest.yml on the default branch",
    });
  });

  it("fails ingestion at once when no workflow could be started, with each gap", () => {
    const noWorkflow = stored(
      [],
      [
        {
          step: "lore-ingest.yml",
          error: "the workflow is not on the default branch",
        },
      ],
    );

    expect(
      validationOf(noWorkflow, null, new Date("2026-11-28T10:05:00Z"))
        .ingestion,
    ).toEqual({
      status: "failed",
      detail:
        "The first ingest was not started: lore-ingest.yml: the workflow is not on the default branch",
    });
  });

  it("keeps an ingest before onboarding from counting: last ingest at 09:00 still waits", () => {
    expect(
      validationOf(
        stored(["lore-ingest.yml"]),
        new Date("2026-11-28T09:00:00Z"),
        new Date("2026-11-28T10:10:00Z"),
      ).ingestion.status,
    ).toEqual("waiting");
  });
});
