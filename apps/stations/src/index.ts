// The stations process: opens the pool, loads shared approval config, serves, emits the cron ticks every scheduled sweep hangs off, and drains the bus for the events and nodes whose station runs here.

import {
  onTerminationSignals,
  runEntrypoint,
} from "@re-cinq/lore-shared/lib/process-entry.js";
import {
  endPools,
  getPool,
  initPool,
} from "@re-cinq/lore-shared/db/pg-pool.js";
import { Llm } from "@re-cinq/lore-shared/llm/llm.js";
import { watchLlmHealth } from "@re-cinq/lore-shared/llm/llm-health.js";
import { PgRunStartStore } from "@re-cinq/lore-shared/floor/run-starts-pg.js";
import { enforceBootEnv } from "./outbound/boot-env.js";
import { startServer } from "./transport/server.js";
import { createRequire } from "node:module";
import { reportServiceStart } from "@re-cinq/lore-shared/project/service-versions/package-versions.js";
import { WRITE_LEVEL_ONBOARDING } from "@re-cinq/lore-shared/models/service-version.js";
import { PgServiceVersions } from "@re-cinq/lore-shared/project/service-versions/service-versions-pg.js";
import { startStationDrain } from "./events/loop-boot.js";
import {
  deliveries,
  eventProxy,
  eventReporter,
  pipeline,
  settings,
  usage,
} from "./outbound/queues.js";
import { CRON_EMITTERS } from "@re-cinq/lore-shared/scheduler/cron-emitters.js";
import {
  createCronScheduler,
  registerCronEmitters,
} from "@re-cinq/lore-shared/scheduler/cron-scheduler.js";
import { DEFAULT_DRAIN_TIMEOUT_MS } from "@re-cinq/lore-shared/project/events/event-tuning.js";
import { startDeliveryReaper } from "@re-cinq/lore-shared/housekeeping/delivery-reaper.js";
import { requiredPort } from "@re-cinq/lore-shared/lib/required-env.js";
import {
  floorConfigured,
  useMirrorOwner,
  useRunStarts,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { startCodeReviewStations } from "./code-review/index.js";
import { startPlanningStations } from "./planning/index.js";
import { startMergeStations } from "./merge/index.js";
import {
  armAutoMergeFor,
  startAutoMergeStations,
} from "./auto-merge/station.js";
import { useAutoMergeArmer } from "./outbound/auto-merge-arm.js";
import { wireHeadReady } from "./events/head-ready-wiring.js";
import { startDigestStations } from "./digest/index.js";
import { startChangelogStations } from "./changelog/index.js";
import { startReleaseStations } from "./release/index.js";
import { startOnboardStations } from "./onboard/index.js";
import { startSpecUpkeepStations } from "./spec-upkeep/index.js";
import { startSpecTicketsStations } from "./spec-tickets/index.js";
import { startImplementationLoopStations } from "./implementation-loop/index.js";
import { startIssueTriageStations } from "./issue-triage/index.js";
import {
  metricsPortFromEnv,
  startPrometheusMetrics,
} from "@re-cinq/lore-shared/otel/prometheus-metrics.js";
import { observeBusQueueDepth } from "@re-cinq/lore-shared/otel/metrics.js";
import { STATIONS_SUBSCRIBER } from "./events/subscriptions.js";

const PORT = requiredPort(process.env, "PORT");

// The bundled packages GET /api/versions lists for stations, as this module resolves them.
const STATIONS_REPORT = {
  service: "stations",
  required: createRequire(import.meta.url),
  bundled: ["@re-cinq/floor-client", "@re-cinq/floor-station"],
  capabilities: [WRITE_LEVEL_ONBOARDING],
};

// How long shutdown waits for the event queue to drain — long enough for a backlog, short enough not to hold a rollout past its grace period.
async function main(): Promise<void> {
  // Before anything connects: a refused start is one log line, not a first planning visit that fails.
  enforceBootEnv();

  const metrics = startServiceMetrics();

  await initDatabaseWiring();

  // Before the server: a published node with nobody claiming it sits open until reaped, and merge_step has no pod fallback.
  const drain = await startStationDrain(drainDeps());

  // Started before the server: the queue only drains while its loop runs, so an earlier emit would sit in memory until shutdown noticed it.
  await eventProxy().start();
  void startCronTicks();
  // The bus's crash recovery for every subscriber: this service is the one that keeps it now (specs/external-floor FR16).
  startDeliveryReaper(() => deliveries().reapStuck());

  const stopServer = await startServer(PORT);
  const floorStations = startFloorStations();

  const shutdown = shutdownHandler(drain, async () => {
    await Promise.all(floorStations.map((station) => station.stop()));
    await stopServer();
    await metrics.stop();
  });

  onTerminationSignals(shutdown);
}

async function initDatabaseWiring(): Promise<void> {
  initPool();
  configureFloorGuards();
  useAutoMergeArmer(armAutoMergeFor);
  wireHeadReady();
  await reportServiceStart(new PgServiceVersions(getPool()), STATIONS_REPORT);
  observeBusQueueDepth(() => deliveries().pendingCount(STATIONS_SUBSCRIBER));
  configureLlm();
}

// Service-run stations may call a model (the retrospective's Haiku curation); wiring the UsagePort here makes those land in pipeline.llm_calls like the Floor's own calls.
function configureLlm(): void {
  Llm.configure({ usage: usage() });
  void watchLlmHealth({
    env: process.env,
    service: "stations",
    log: console.error,
  });
}

function configureFloorGuards(): void {
  useMirrorOwner((repo) => settings().mirrorOwner(repo));
  useRunStarts(new PgRunStartStore(getPool()));
}

// First thing in the process: an instrument touched before the provider exists is a no-op for good (ADR-050).
function startServiceMetrics() {
  return startPrometheusMetrics({
    serviceName: "lore-stations",
    port: metricsPortFromEnv(process.env),
  });
}

/** The `cron.<name>.tick` events every scheduled sweep and line start hangs off. This service is their one emitter (specs/external-floor FR16); it runs a single replica, and the scheduler reads each job's last run from `pipeline.job_runs`, so an emitter still running elsewhere during a rollout takes turns with it. */
function startCronTicks(): Promise<void> {
  const scheduler = createCronScheduler(pipeline().jobRuns);

  registerCronEmitters(scheduler, CRON_EMITTERS, (event) =>
    eventReporter().insert(event),
  );

  return scheduler.start();
}

/** The floor's stations claim from the floor's queue, not the bus: without a floor there is nothing for them to ask. */
function startFloorStations() {
  return floorConfigured()
    ? [
        ...startCodeReviewStations(),
        ...startPlanningStations(),
        ...startMergeStations(),
        ...startAutoMergeStations(),
        ...startDigestStations(),
        ...startChangelogStations(),
        ...startReleaseStations(),
        ...startOnboardStations(),
        ...startSpecUpkeepStations(),
        ...startImplementationLoopStations(),
        ...startIssueTriageStations(),
        ...startSpecTicketsStations(),
      ]
    : [];
}

/** Each call goes through `deliveries()` rather than capturing it — the singleton is lazy because it needs an initialised pool, which `main` has only just arranged. */
function drainDeps(): Parameters<typeof startStationDrain>[0] {
  return {
    subscribe: (subscriber, subs) => deliveries().subscribe(subscriber, subs),
    reconcileDeliveries: (withinMinutes) =>
      deliveries().reconcileDeliveries(withinMinutes),
    claim: (subscriber, limit, exclude) =>
      deliveries().claim(subscriber, limit, exclude),
    markDone: (id) => deliveries().markDone(id),
    markFailed: (id, error, backoff) =>
      deliveries().markFailed(id, error, backoff),
    markDead: (id, error) => deliveries().markDead(id, error),
  };
}

/** Shutdown in the order the failure modes demand: stop claiming, stop serving, then drain the in-memory queue BEFORE the pool closes — a dropped resume leaves its parked node waiting for the reaper. */
function shutdownHandler(
  drain: NodeJS.Timeout,
  stopServer: () => Promise<void>,
): (signal: string) => Promise<void> {
  return async (signal: string) => {
    console.log(`[stations] ${signal} — shutting down`);
    clearInterval(drain);
    await stopServer();

    const undrained = await eventProxy().stop(DEFAULT_DRAIN_TIMEOUT_MS);

    if (undrained > 0) {
      console.error(
        `[stations] exiting with ${undrained} undelivered event(s) — the reconcile pass is what re-emits them`,
      );
    }
    await endPools();
    process.exit(0);
  };
}

runEntrypoint("stations", main);
