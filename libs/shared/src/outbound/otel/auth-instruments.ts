import type { Meter } from "@opentelemetry/api";

export function authInstruments(meter: Meter) {
  return {
    authRefusals: meter.createCounter("lore.auth.refusals", {
      description: "Requests lore-api refused, by reason",
    }),
    tokenRefreshFailures: meter.createCounter(
      "lore.auth.token_refresh_failures",
      {
        description: "GitHub user-token refreshes that failed",
      },
    ),
    revocationFailures: meter.createCounter("lore.auth.revocation_failures", {
      description: "GitHub App revocation events that failed to be handled",
    }),
  };
}
