/** The drain loop (layer 2): claim a batch, dispatch each event to its registered handler, transition the row. At-least-once. */

import { recordBusDelivery } from "../../otel/metrics.js";
import { decideRetry, retryBudgetOf } from "./retry.js";
import type { EventDeliveryRow as EventRow } from "./event-deliveries-port.js";

/** Row identity a handler may need (e.g. to hand a large payload off by reference); handlers that don't care ignore it. */
export interface EventMeta {
  eventId: string;
}

/** A handler: self-sources its own deps; params carry the event payload. */
export type EventHandler = (
  params: Record<string, unknown>,
  meta?: EventMeta,
) => Promise<void>;

export type { EventRow };

export interface LoopDeps {
  resolve: (eventName: string) => EventHandler | undefined;
  claim: (limit: number, excludeEventNames: string[]) => Promise<EventRow[]>;
  markDone: (id: string) => Promise<void>;
  markFailed: (
    id: string,
    error: string,
    backoffSeconds: number,
  ) => Promise<void>;
  markDead: (id: string, error: string) => Promise<void>;
  batchSize?: number;
  /** The most handlers in flight across drain ticks; a tick claims only the free slots. */
  maxInFlight?: number;
  /** Deadline before a serial handler's family slot is released (test hook). */
  serialDeadlineMs?: number;
  /** Serial-family override (test hook); defaults to the module set — empty since specs/ingest-station FR6. */
  serialFamilies?: ReadonlySet<string>;
}

/** A serial handler outliving this deadline releases its family slot before the reaper (600s) re-queues the row (observed 2026-07-16: one hung call froze spec_trace ingestion). */
const SERIAL_DEADLINE_MS = 620_000;

const releaseAfter = (ms: number): Promise<"deadline"> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve("deadline"), ms);

    timer.unref();
  });

/** Families whose handlers contend on shared external state, excluded at CLAIM time; EMPTY since specs/ingest-station FR6 (isolation now comes from one-pod-per-event). */
const SERIAL_FAMILIES: ReadonlySet<string> = new Set();

/** Serial families with a handler in flight, shared across drain ticks. */
const busyFamilies = new Set<string>();

/** A tick runs every second whether or not the last one finished: without a cap, slow handlers pile up until the pg pool is empty and /healthz hangs (2026-12-11, stations restarted every 90 s). */
const MAX_IN_FLIGHT = 20;

/** Handlers claimed and not yet finished, shared across drain ticks. */
let inFlight = 0;

/** A rejection here means the mark-op itself failed (e.g. DB down mid-drain); surface it rather than letting it vanish. */
const logTransitionFailure = (ev: EventRow) => (reason: unknown) =>
  console.error(
    `[events] drain: transition failed for ${ev.event_name} (${ev.id}):`,
    reason,
  );

/** Wire the real store + start the 1s drain; STORE is passed in since both the Floor and the stations service drain their own deliveries. Returns the timer for shutdown/tests. */
export function startEventLoop(
  deps: LoopDeps,
  intervalMs = 1000,
): NodeJS.Timeout {
  console.log("[events] drain loop started");

  return setInterval(() => {
    drainOnce(deps).catch((err) =>
      console.error("[events] drain tick failed:", err),
    );
  }, intervalMs);
}

export async function drainOnce(deps: LoopDeps): Promise<number> {
  const free = (deps.maxInFlight ?? MAX_IN_FLIGHT) - inFlight;
  const limit = Math.min(deps.batchSize ?? 20, free);

  if (limit <= 0) {
    return 0;
  }
  inFlight += limit;
  const batch = await deps.claim(limit, [...busyFamilies]).finally(() => {
    inFlight -= limit;
  });

  if (batch.length === 0) {
    return 0;
  }
  inFlight += batch.length;
  await runBatch(batch, deps);

  return batch.length;
}

async function runBatch(batch: EventRow[], deps: LoopDeps): Promise<void> {
  const serialFamilies = deps.serialFamilies ?? SERIAL_FAMILIES;
  const parallel = batch
    .filter((ev) => !serialFamilies.has(ev.event_name))
    .map((ev) =>
      freeing(handleOne(ev, deps).catch(logTransitionFailure(ev)), 1),
    );

  const serialByFamily = groupByFamily(
    batch.filter((ev) => serialFamilies.has(ev.event_name)),
  );
  const serial = [...serialByFamily.entries()].map(([family, events]) =>
    freeing(drainFamily(family, events, deps), events.length),
  );

  await Promise.all([...parallel, ...serial]);
}

/** Frees the slots of work once it settles. */
function freeing(work: Promise<void>, slots: number): Promise<void> {
  return work.finally(() => {
    inFlight -= slots;
  });
}

/** Buckets events by event_name, preserving arrival order within each family. */
function groupByFamily(events: EventRow[]): Map<string, EventRow[]> {
  const byFamily = new Map<string, EventRow[]>();

  for (const ev of events) {
    byFamily.set(ev.event_name, [...(byFamily.get(ev.event_name) ?? []), ev]);
  }

  return byFamily;
}

/** One serial family's events, strictly in order, with the family slot held for the duration. */
async function drainFamily(
  family: string,
  events: EventRow[],
  deps: LoopDeps,
): Promise<void> {
  const deadlineMs = deps.serialDeadlineMs ?? SERIAL_DEADLINE_MS;

  busyFamilies.add(family);

  try {
    for (const ev of events) {
      await handleSerial(ev, deps, deadlineMs);
    }
  } finally {
    busyFamilies.delete(family);
  }
}

/** One serial event, racing its handler against the slot-release deadline: a handler that never returns would otherwise keep its whole family unclaimable forever, and the reaper's retry is a better outcome than a permanently stalled queue. */
async function handleSerial(
  ev: EventRow,
  deps: LoopDeps,
  deadlineMs: number,
): Promise<void> {
  const outcome = await Promise.race([
    handleOne(ev, deps).catch(logTransitionFailure(ev)),
    releaseAfter(deadlineMs),
  ]);

  if (outcome === "deadline") {
    console.error(
      `[events] serial handler for ${ev.event_name} (${ev.id}) exceeded ${deadlineMs}ms — releasing the family slot to its reaped retry`,
    );
  }
}

export async function handleOne(ev: EventRow, deps: LoopDeps): Promise<void> {
  const handler = deps.resolve(ev.event_name);

  if (!handler) {
    // Unknown name = config error, not transient — subscription set and registry have drifted apart.
    await deadLetter(deps, ev, `no handler for ${ev.event_name}`);

    return;
  }

  try {
    // event_id, NOT id: `id` addresses the DELIVERY; a handler citing an event needs the event itself.
    await handler(ev.params ?? {}, { eventId: ev.event_id });
    await deps.markDone(ev.id);
    recordBusDelivery(ev.event_name, "done");
  } catch (err) {
    await retryOrDeadLetter(deps, ev, err);
  }
}

async function retryOrDeadLetter(
  deps: LoopDeps,
  ev: EventRow,
  err: unknown,
): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  const decision = decideRetry({
    attempts: ev.attempts,
    max: retryBudgetOf(err),
  });

  if (decision.kind === "retry") {
    await deps.markFailed(ev.id, message, decision.backoffSeconds);
    recordBusDelivery(ev.event_name, "failed");

    return;
  }
  await deadLetter(deps, ev, message);
}

/** Give up on a delivery, out loud — dead-lettering used to write the row and say nothing, and the row itself is deleted by the hourly prune a week later. */
async function deadLetter(
  deps: LoopDeps,
  ev: EventRow,
  reason: string,
): Promise<void> {
  console.error(
    `[events] dead-lettered ${ev.event_name} (delivery ${ev.id}, event ${ev.event_id}) after ${ev.attempts} attempt(s): ${reason}`,
  );
  await deps.markDead(ev.id, reason);
  recordBusDelivery(ev.event_name, "dead");
}
