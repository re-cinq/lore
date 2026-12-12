// Writes the edge sets one ledger key owns (a test file's, a document's) to Utopia's edge-set route (re-cinq/utopia RC-055): one request per set, one request in flight. Two ledger rows keep track of them. `/edge-sets-open:<key>` holds every set still to write or delete; it is written before the first request, so a worker that stops between a request and its record leaves the set open and the next write takes it up. `/edge-sets:<key>` holds only the sets that landed. A set the next write no longer has, in either row, is deleted, but only once every write of the plan landed or was refused for good: a set renamed by a new split keeps serving its edges until its replacement is there.

import type { EdgePlan } from "../../../domain/utopia/edges/edge-plan.js";
import type { EdgePhases } from "../../../domain/utopia/edges/edge-phases.js";
import {
  edgeSetRequest,
  type EdgeLimits,
  type EdgeSet,
  type EdgeSetOutcome,
  type EdgeSetRequest,
} from "../../../domain/utopia/edges/edge-sets.js";
import type { PushedItemLedger } from "../docs/mirror-document.js";
import type { MirrorOutcome } from "../push-items.js";

/** Where a file's edge sets go, and where each relation stands; absent when no relation is moved. */
export interface EdgeWriterDeps extends EdgeSetWrites {
  phases: EdgePhases;
}

/** The route's two writes and the bounds of one request. */
export interface EdgeSetWrites {
  putEdgeSet(
    request: EdgeSetRequest,
    beforeAttempt?: () => Promise<void>,
  ): Promise<EdgeSetOutcome>;
  deleteEdgeSet(
    set: string,
    beforeAttempt?: () => Promise<void>,
  ): Promise<EdgeSetOutcome>;
  limits?: EdgeLimits;
}

type Check = () => Promise<void>;

/** The ledger key a file's landed set keys are kept under: a leading `/`, which no repository path starts with, like the pending tombstones. */
export function edgeSetsKeyOf(key: string): string {
  return `/edge-sets:${key}`;
}

/** The ledger key a file's set keys still to write or delete are kept under. */
export function edgeSetsOpenKeyOf(key: string): string {
  return `/edge-sets-open:${key}`;
}

type SetLedger = Pick<PushedItemLedger, "pushedFor" | "record">;

/** Whether every set the file's last write meant to write or delete landed: nothing is open. */
export async function edgeSetsSettled(
  ledger: Pick<PushedItemLedger, "pushedFor">,
  key: string,
): Promise<boolean> {
  return (await ledger.pushedFor(edgeSetsOpenKeyOf(key))).length === 0;
}

/** Writes the plan's sets one after the other and deletes the file's sets the plan no longer has, landed or open. Every set to write or delete is recorded as open before the first request; afterwards the landed row holds the sets whose write landed and the open row the sets whose request failed, each named, so the next push takes them up again. */
export async function writeEdgeSets(
  deps: EdgeSetWrites,
  ledger: SetLedger,
  { key: testKey, plan }: { key: string; plan: EdgePlan },
  beforeAttempt?: Check,
): Promise<MirrorOutcome> {
  const known = await knownSetKeys(ledger, testKey);
  const current = new Set(plan.sets.map((set) => set.key));
  const gone = known.filter((key) => !current.has(key));

  await recordOpen(ledger, testKey, { current, gone });
  const written = await sendAll(deps, { sets: plan.sets, gone }, beforeAttempt);

  await settleSetKeys(ledger, testKey, { current, gone, written });

  return tally(written);
}

/** The landed row keeps each set the plan has whose write landed, or that had landed before and whose replacement failed, as Utopia still holds its last version; the sets whose request failed stay open. */
async function settleSetKeys(
  ledger: SetLedger,
  key: string,
  { current, gone, written }: Settled,
): Promise<void> {
  const landed = await ledger.pushedFor(edgeSetsKeyOf(key));
  const failedKeys = new Set(written.flatMap((one) => one.failedKey ?? []));
  const stillHeld = (set: string) =>
    !failedKeys.has(set) || landed.includes(set);
  const open = [...failedKeys].map((set) =>
    gone.includes(set) ? openDelete(set) : set,
  );

  await ledger.record(edgeSetsKeyOf(key), [...current].filter(stillHeld));
  await ledger.record(edgeSetsOpenKeyOf(key), open);
}

/** Every set the write is about to write or delete, recorded before the first request. */
function recordOpen(
  ledger: SetLedger,
  key: string,
  { current, gone }: Pick<Settled, "current" | "gone">,
): Promise<void> {
  return ledger.record(edgeSetsOpenKeyOf(key), [
    ...current,
    ...gone.map(openDelete),
  ]);
}

/** An open delete is kept with a leading `-`, so an open write still tells a live file from a deleted one. */
function openDelete(set: string): string {
  return `-${set}`;
}

interface Settled {
  current: ReadonlySet<string>;
  gone: readonly string[];
  written: readonly Written[];
}

/** Every set key the file may have in Utopia: the landed ones and the ones still open, once each, in that order. */
async function knownSetKeys(ledger: SetLedger, key: string): Promise<string[]> {
  return [
    ...new Set([
      ...(await ledger.pushedFor(edgeSetsKeyOf(key))),
      ...(await ledger.pushedFor(edgeSetsOpenKeyOf(key))).map((set) =>
        set.replace(/^-/, ""),
      ),
    ]),
  ];
}

/** One request's result. `failedKey` alone, with no `failed`, is a delete held back until the plan's writes land; `retry` marks a failure the next push may get through. */
interface Written {
  action?: EdgeSetOutcome["result"];
  failed?: string;
  failedKey?: string;
  retry?: boolean;
}

/** Writes the plan's sets in turn, then deletes the gone ones unless a write may still land later. */
async function sendAll(
  deps: EdgeSetWrites,
  { sets, gone }: { sets: readonly EdgeSet[]; gone: readonly string[] },
  beforeAttempt?: Check,
): Promise<Written[]> {
  const puts = await inTurn(
    sets.map((set) => () => put(deps, set, beforeAttempt)),
  );

  return [
    ...puts,
    ...(await deletesAfter(puts, gone, (key) =>
      remove(deps, key, beforeAttempt),
    )),
  ];
}

/** The plan's gone sets deleted, or each held back as open when a write of the plan may still land on a later push. */
function deletesAfter(
  puts: readonly Written[],
  gone: readonly string[],
  remove: (key: string) => Promise<Written>,
): Promise<Written[]> {
  return puts.some((one) => one.retry)
    ? Promise.resolve(gone.map((key) => ({ failedKey: key })))
    : inTurn(gone.map((key) => () => remove(key)));
}

async function inTurn(steps: (() => Promise<Written>)[]): Promise<Written[]> {
  const written: Written[] = [];

  for (const step of steps) {
    written.push(await step());
  }

  return written;
}

function put(
  deps: EdgeSetWrites,
  set: EdgeSet,
  beforeAttempt?: Check,
): Promise<Written> {
  const plan = edgeSetRequest(set, deps.limits);

  return plan.ok
    ? attempt(set.key, () => deps.putEdgeSet(plan.request, beforeAttempt))
    : Promise.resolve({
        failed: `${set.key}: ${plan.reason}`,
        failedKey: set.key,
      });
}

function remove(
  deps: EdgeSetWrites,
  key: string,
  beforeAttempt?: Check,
): Promise<Written> {
  return attempt(key, () => deps.deleteEdgeSet(key, beforeAttempt));
}

async function attempt(
  key: string,
  send: () => Promise<EdgeSetOutcome>,
): Promise<Written> {
  try {
    return { action: (await send()).result };
  } catch (failure) {
    return {
      failed: `${key}: ${messageOf(failure)}`,
      failedKey: key,
      retry: mayPassLater(failure),
    };
  }
}

/** False for Utopia's refusal of the request itself (a 4xx other than a timeout, a conflict or a rate limit), which the same set meets again; a relation whose phrase an ontology import bound again passes once it is unbound. */
function mayPassLater(failure: unknown): boolean {
  const status = statusOf(failure);
  const refused = status >= 400 && status < 500 && !PASS_LATER.includes(status);

  return !refused || String(failure).includes("predicate_phrase_bound");
}

/** Timeout, conflict, rate limit: 4xx answers the same request may get through. */
const PASS_LATER = [408, 409, 429];

function statusOf(failure: unknown): number {
  return typeof failure === "object" && failure !== null && "status" in failure
    ? Number(failure.status)
    : Number.NaN;
}

function tally(written: readonly Written[]): MirrorOutcome {
  const count = (...actions: EdgeSetOutcome["result"][]) =>
    written.filter((one) => one.action && actions.includes(one.action)).length;

  return {
    items: written.filter((one) => one.action || one.failed).length,
    created: count("created"),
    updated: count("updated", "deleted"),
    unchanged: count("unchanged"),
    failed: written.flatMap((one) => one.failed ?? []),
  };
}

function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
