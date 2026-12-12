// Writes the edge sets one ledger key owns (a test file's, a document's) to Utopia's edge-set route (re-cinq/utopia RC-055): one request per set, one request in flight. Two ledger rows keep track of them. `/edge-sets-open:<key>` holds every set still to write or delete; it is written before the first request, so a worker that stops between a request and its record leaves the set open and the next write takes it up. `/edge-sets:<key>` holds only the sets that landed. A set the next write no longer has, in either row, is deleted. A set that does not fit one request kept what it says in the statement items (edges/edge-plan.ts) and is counted and logged here.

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
  logKept(testKey, plan);
  const landed = await ledger.pushedFor(edgeSetsKeyOf(testKey));
  const known = await knownSetKeys(ledger, testKey);
  const current = new Set(plan.sets.map((set) => set.key));
  const gone = known.filter((key) => !current.has(key));

  await recordOpen(ledger, testKey, { current, gone });
  const written = await inTurn([
    ...plan.sets.map((set) => () => put(deps, set, beforeAttempt)),
    ...gone.map((key) => () => remove(deps, key, beforeAttempt)),
  ]);

  await settleSetKeys(ledger, testKey, { current, gone, landed, written });

  return tally(written);
}

/** The landed row keeps each set the plan has whose write landed, or that had landed before and whose replacement failed, as Utopia still holds its last version; the sets whose request failed stay open. */
async function settleSetKeys(
  ledger: SetLedger,
  key: string,
  { current, gone, landed, written }: Settled,
): Promise<void> {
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
  landed: readonly string[];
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

/** The sets kept in the items are counted, never dropped in silence. */
function logKept(testKey: string, { kept }: EdgePlan): void {
  const sets = kept.map(({ key, reason }) => `${key} (${reason})`);

  if (sets.length > 0) {
    console.warn(
      `[utopia-mirror] ${testKey}: ${sets.length} edge set(s) over one request kept in the statement items: ${sets.join(", ")}`,
    );
  }
}

interface Written {
  action?: EdgeSetOutcome["result"];
  failed?: string;
  failedKey?: string;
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
    return { failed: `${key}: ${messageOf(failure)}`, failedKey: key };
  }
}

function tally(written: readonly Written[]): MirrorOutcome {
  const count = (...actions: EdgeSetOutcome["result"][]) =>
    written.filter((one) => one.action && actions.includes(one.action)).length;

  return {
    items: written.length,
    created: count("created"),
    updated: count("updated", "deleted"),
    unchanged: count("unchanged"),
    failed: written.flatMap((one) => one.failed ?? []),
  };
}

function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
