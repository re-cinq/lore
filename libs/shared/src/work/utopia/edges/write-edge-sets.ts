// Writes the edge sets one ledger key owns (a test file's, a document's) to Utopia's edge-set route (re-cinq/utopia RC-055): one request per set, one request in flight. The set keys that landed are kept in the ledger under `/edge-sets:<key>`, so a set the next write no longer has, or every set of a deleted file, is deleted. A set that does not fit one request kept what it says in the statement items (edges/edge-plan.ts) and is counted and logged here.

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

/** Writes the plan's sets one after the other, deletes the file's sets the plan no longer has, and records the keys that stand. A set that fails is named and its key kept, so the next push writes it again. */
export async function writeEdgeSets(
  deps: EdgeSetWrites,
  ledger: Pick<PushedItemLedger, "pushedFor" | "record">,
  { key: testKey, plan }: { key: string; plan: EdgePlan },
  beforeAttempt?: Check,
): Promise<MirrorOutcome> {
  logKept(testKey, plan);
  const before = await ledger.pushedFor(edgeSetsKeyOf(testKey));
  const current = new Set(plan.sets.map((set) => set.key));
  const gone = before.filter((key) => !current.has(key));
  const written = await inTurn([
    ...plan.sets.map((set) => () => put(deps, set, beforeAttempt)),
    ...gone.map((key) => () => remove(deps, key, beforeAttempt)),
  ]);
  const failedKeys = written.flatMap((one) => one.failedKey ?? []);

  await ledger.record(edgeSetsKeyOf(testKey), [
    ...new Set([...current, ...failedKeys]),
  ]);

  return tally(written);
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
