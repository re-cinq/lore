import type { Meter } from "@opentelemetry/api";

export function floorInstruments(meter: Meter) {
  return {
    floorStarts: meter.createCounter("lore.floor.starts", {
      description:
        "Runs Lore started on the floor, by line and whether it joined one already open",
    }),
    webhookEvents: meter.createCounter("lore.webhook.events", {
      description:
        "GitHub deliveries captured onto the bus, by the event they became",
    }),
    utopiaMirrorFailures: meter.createCounter("lore.utopia.mirror_failures", {
      description:
        "Spec and ADR ingests whose mirror into Utopia failed, by repo; the ingest itself still landed",
    }),
    ...loopInstruments(meter),
  };
}

function loopInstruments(meter: Meter) {
  return {
    loopTickets: meter.createCounter("lore.loop.tickets", {
      description:
        "Implementation loop tickets settled, by repository and result (merged, closed_done, parked, deferred, requeued)",
    }),
    reviewChangesRequested: meter.createCounter(
      "lore.review.changes_requested",
      {
        description:
          "Changes-requested reviews on implementation loop pull requests (Gate 2 rejections), by repo",
      },
    ),
  };
}
