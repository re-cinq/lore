import { describe, it, expect } from "vitest";
import type { PingDelivery, WebhookEnsured } from "@re-cinq/lore-shared";
import {
  validateOnboarding,
  type OnboardingValidationDeps,
} from "./onboarding-validation.js";

const AT = "2026-11-28T10:00:00.000Z";
const INGEST = { started: ["lore-ingest.yml", "lore-tests.yml"], gaps: [] };

function deps(
  ensured: WebhookEnsured,
  delivery: PingDelivery | null,
): OnboardingValidationDeps & { pinged: number[] } {
  const pinged: number[] = [];

  return {
    pinged,
    host: "lore.example.com",
    now: () => new Date(AT),
    ensureWebhook: () => Promise.resolve(ensured),
    pingDelivery: (hookId) => {
      pinged.push(hookId);

      return Promise.resolve(delivery);
    },
  };
}

describe("validateOnboarding", () => {
  it("records hook 7 in place, the ping delivered with HTTP 200 and the two workflows started", async () => {
    expect(
      await validateOnboarding(
        deps(
          { ok: true, hookId: 7, created: false },
          { statusCode: 200, status: "OK" },
        ),
        INGEST,
      ),
    ).toEqual({
      at: AT,
      webhook: {
        status: "passed",
        detail: "Lore's webhook is in place (hook 7)",
      },
      roundTrip: {
        status: "passed",
        detail: "GitHub delivered the ping to lore.example.com (HTTP 200)",
      },
      ingest: INGEST,
    });
  });

  it("does not wait for a ping when the webhook could not be set, and says the round trip was not tried", async () => {
    const refused = deps({ ok: false, reason: "secret_not_configured" }, null);
    const validation = await validateOnboarding(refused, INGEST);

    expect({ roundTrip: validation.roundTrip, pinged: refused.pinged }).toEqual(
      {
        roundTrip: {
          status: "failed",
          detail: "Not tried: the webhook is not in place",
        },
        pinged: [],
      },
    );
  });
});
