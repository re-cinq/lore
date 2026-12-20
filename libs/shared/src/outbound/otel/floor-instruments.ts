import type { Meter } from "@opentelemetry/api";

const LEAD_TIME_BUCKETS = [
  60, 300, 900, 1800, 3600, 7200, 14400, 28800, 43200, 86400, 172800, 604800,
];

const CHANGE_COST_BUCKETS = [0.1, 0.5, 1, 2, 5, 10, 20, 50, 100, 250];

export function floorInstruments(meter: Meter) {
  return {
    ...floorCoreInstruments(meter),
    ...loopCounters(meter),
    ...loopHistograms(meter),
    ...reviewInstruments(meter),
  };
}

function floorCoreInstruments(meter: Meter) {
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
  };
}

function loopCounters(meter: Meter) {
  return {
    loopTickets: meter.createCounter("lore.loop.tickets", {
      description:
        "Implementation loop tickets settled, by repository and result (merged, closed_done, parked, deferred, requeued)",
    }),
    ticketsFirstPass: meter.createCounter("lore.tickets.first_pass", {
      description:
        "Merged loop tickets by repo and whether they passed every checkpoint on the first attempt",
    }),
    ...parkedCounter(meter),
    humanInterventions: meter.createCounter("lore.human.interventions", {
      description:
        "Human actions the factory needed per story, by repository and kind (pr_closed_unmerged, human_commit, park_answered, ticket_edited)",
    }),
    ...reviewCounters(meter),
  };
}

function parkedCounter(meter: Meter) {
  return {
    ticketsParkedUnclear: meter.createCounter("lore.tickets.parked_unclear", {
      description:
        "Loop tickets parked because the definition of done found them unclear, by repository and reason (story_unclear, rule_unclear, decision_needed)",
    }),
  };
}

function reviewCounters(meter: Meter) {
  return {
    reviewChangesRequested: meter.createCounter(
      "lore.review.changes_requested",
      {
        description:
          "Changes-requested reviews on implementation loop pull requests (Gate 2 rejections), by repo",
      },
    ),
    reviewRejectedAfterPass: meter.createCounter(
      "lore.review.rejected_after_pass",
      {
        description:
          "Human changes-requested reviews on a head the lore/code-review check passed, by repo",
      },
    ),
  };
}

function loopHistograms(meter: Meter) {
  return {
    ticketLeadTime: meter.createHistogram("lore.ticket.lead_time_seconds", {
      description:
        "Lead time of an implementation loop ticket in seconds, by repository and phase (queued_to_pr, pr_to_merged, total)",
      advice: {
        explicitBucketBoundaries: LEAD_TIME_BUCKETS,
      },
    }),
    ...changeCostHistogram(meter),
    reviewResponse: meter.createHistogram("lore.review.response_seconds", {
      description: "Seconds a requested review waited for a person",
      advice: {
        explicitBucketBoundaries: LEAD_TIME_BUCKETS,
      },
    }),
  };
}

function changeCostHistogram(meter: Meter) {
  return {
    changeCost: meter.createHistogram("lore.change.cost_usd", {
      description:
        "Floor cost in US dollars of every run keyed on a merged loop ticket, by repo; a change with any run of unknown cost is not observed",
      advice: {
        explicitBucketBoundaries: CHANGE_COST_BUCKETS,
      },
    }),
  };
}

function reviewInstruments(meter: Meter) {
  return {
    openBlockingFindings: meter.createGauge("lore.open_blocking_findings", {
      description:
        "Blocking Lore findings still open when the repository's latest pull request merged",
    }),
    openBlockingFindingsAtMerge: meter.createCounter(
      "lore.open_blocking_findings.at_merge",
      {
        description:
          "Blocking Lore findings open at merge, summed over merged pull requests, by repo",
      },
    ),
  };
}
