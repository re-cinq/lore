// The push every Utopia mirror kind shares: items pushed four at a time, counting what Utopia said of each.

import { enforceTrue } from "../../lib/enforce.js";
import {
  staleItemTombstones,
  type PushItem,
  type StatementItem,
} from "../../domain/utopia/statements.js";
import type { PushedItemLedger } from "./docs/mirror-document.js";
import type { IngestDocument } from "../../domain/utopia/memory/memory-documents.js";
import {
  UtopiaError,
  type DocumentPushOutcome,
  type PushAction,
  type PushOutcome,
} from "../../outbound/utopia/utopia-client.js";
import { busyStatus } from "../../outbound/utopia/utopia-retries.js";

export const CONCURRENCY = 4;

export interface MirrorDeps {
  push(
    pushed: PushItem,
    beforeAttempt?: () => Promise<void>,
  ): Promise<PushOutcome>;
}

export interface MirrorOutcome {
  items: number;
  created: number;
  updated: number;
  unchanged: number;
  /** `<external id>: <message>` for every push that threw; the rest still landed. */
  failed: string[];
}

/** {@link MirrorDeps} for a mirror that remembers what it pushed under each key, so a part gone since the last push is tombstoned. */
export interface LedgeredMirrorDeps extends MirrorDeps {
  /** The item ids last pushed for each key (`test:<path>`, `code:<path>`). */
  ledger: PushedItemLedger;
  /** Utopia only marks a tombstoned item missing; its facts stand until the source is swept. */
  sweepMissing(): Promise<void>;
}

export interface DocumentMirrorDeps {
  push(document: IngestDocument): Promise<DocumentPushOutcome>;
}

/** Pushes the items four at a time, counting what Utopia said of each; an item whose push threw is named under `failed` and the rest still land. */
export function pushItems(
  deps: MirrorDeps,
  queue: PushItem[],
): Promise<MirrorOutcome> {
  return pushAll(queue, {
    idOf: (pushed) => pushed.externalId,
    push: deps.push,
  });
}

/** {@link pushItems}, naming in queue order the id of every item that did not land, by the same rule `failed` counts it: a push that threw, at once or later, or an answer that says the item did not land. */
export async function pushItemsNamingFailed(
  deps: MirrorDeps,
  queue: PushItem[],
): Promise<{ outcome: MirrorOutcome; failedIds: string[] }> {
  const failed = new Set<string>();
  const outcome = await pushAll(queue, {
    idOf: (pushed) => pushed.externalId,
    push: deps.push,
    onFailure: (externalId) => failed.add(externalId),
  });

  return {
    outcome,
    failedIds: queue
      .map((pushed) => pushed.externalId)
      .filter((externalId) => failed.has(externalId)),
  };
}

/** One key's items and the tombstones of its parts gone since the last push, a failed one pushed once more ({@link pushItemsOnceMore}); the ledger moves on only when every item landed. */
export async function mirrorKeyedItems(
  deps: LedgeredMirrorDeps,
  key: string,
  current: StatementItem[],
): Promise<{ outcome: MirrorOutcome; dropped: boolean }> {
  const removed = staleItemTombstones(
    await deps.ledger.pushedFor(key),
    current,
  );
  const outcome = await pushItemsOnceMore(deps, [...current, ...removed]);

  if (outcome.failed.length === 0) {
    await recordLandedItems(deps.ledger, key, current);
  }

  return { outcome, dropped: removed.length > 0 };
}

function recordLandedItems(
  ledger: PushedItemLedger,
  key: string,
  current: StatementItem[],
): Promise<void> {
  return ledger.recordItems
    ? ledger.recordItems(key, current)
    : ledger.record(
        key,
        current.map(({ externalId }) => externalId),
      );
}

/** {@link pushItems} for a mirror whose pass publishes only when every item landed: an item whose push failed where a later one can land is pushed once more after the rest of the queue, alone, and named under `failed` only when that push fails too. */
function pushItemsOnceMore(
  deps: MirrorDeps,
  queue: PushItem[],
): Promise<MirrorOutcome> {
  return pushAll(queue, {
    idOf: (pushed) => pushed.externalId,
    push: deps.push,
    again: mayLandLater,
  });
}

/** Utopia was busy (429, 5xx) or the push got no answer, rather than refused for what it holds or answered `duplicate`. */
function mayLandLater(error: unknown): boolean {
  if (error instanceof DuplicateContent) {
    return false;
  }

  return !(error instanceof UtopiaError) || busyStatus(error.status);
}

/** Another document holds the item's content: no later push of it lands. */
class DuplicateContent extends Error {}

/** {@link pushItems} for whole text documents, the way an `api` source takes them. */
export function pushDocuments(
  deps: DocumentMirrorDeps,
  queue: IngestDocument[],
): Promise<MirrorOutcome> {
  return pushAll(queue, {
    idOf: (document) => document.external_id,
    push: deps.push,
  });
}

/** What one of Lore's keys (`code:<path>`, `test:<path>`) pushed. */
export interface KeyedOutcome {
  key: string;
  outcome: MirrorOutcome;
}

/** Every key's outcome as one. */
export function combineKeyed(keyed: readonly KeyedOutcome[]): MirrorOutcome {
  return keyed.reduce(
    (sum, { outcome }) => combineOutcomes(sum, outcome),
    emptyOutcome(0),
  );
}

/** Two outcomes as one, for a document pushed to two sources. */
export function combineOutcomes(
  first: MirrorOutcome,
  second: MirrorOutcome,
): MirrorOutcome {
  return {
    items: first.items + second.items,
    created: first.created + second.created,
    updated: first.updated + second.updated,
    unchanged: first.unchanged + second.unchanged,
    failed: [...first.failed, ...second.failed],
  };
}

async function pushAll<Payload>(
  queue: Payload[],
  target: PushTarget<Payload>,
): Promise<MirrorOutcome> {
  const outcome = emptyOutcome(queue.length);
  const later: Payload[] = [];

  await drain([...queue], (next) =>
    pushOne(next, { ...target, later }, outcome),
  );
  await pushOnceMore(later, target, outcome);

  return outcome;
}

/** The failed items pushed once more one at a time, so a busy Utopia is not hit at full width again; once one fails again the rest are named under `failed` unpushed, so a Utopia that hangs costs one more push, not one per item. */
async function pushOnceMore<Payload>(
  later: Payload[],
  target: PushTarget<Payload>,
  outcome: MirrorOutcome,
): Promise<void> {
  const failedBefore = outcome.failed.length;

  for (let next = later.shift(); next; next = later.shift()) {
    await pushOne(next, target, outcome);

    if (outcome.failed.length > failedBefore) {
      break;
    }
  }
  const error = new Error("not pushed again, the push before it failed twice");

  later.forEach((rest) => failed(rest, target, { outcome, error }));
}

async function drain<Payload>(
  pending: Payload[],
  push: (next: Payload) => Promise<void>,
): Promise<void> {
  const worker = async () => {
    for (let next = pending.shift(); next; next = pending.shift()) {
      await push(next);
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}

interface PushTarget<Payload> {
  idOf: (payload: Payload) => string;
  push: (payload: Payload) => Promise<{ action: PushAction | "moved" }>;
  onFailure?: (id: string) => void;
  /** Whether a push that threw this is worth one more push once the rest of the queue is through. */
  again?: (error: unknown) => boolean;
}

/** `later` takes the payloads to push once more; without it a failed push is final. */
type PushTurn<Payload> = PushTarget<Payload> & { later?: Payload[] };

function emptyOutcome(count: number): MirrorOutcome {
  return { items: count, created: 0, updated: 0, unchanged: 0, failed: [] };
}

/** Why a document did not land whole, named by its first failed item; null when every item landed. */
export function mirrorFailure(outcome: MirrorOutcome): string | null {
  const { failed } = outcome;

  return failed.length === 0
    ? null
    : `${failed.length} of ${outcome.items} items failed: ${failed[0]}`;
}

async function pushOne<Payload>(
  payload: Payload,
  target: PushTurn<Payload>,
  outcome: MirrorOutcome,
): Promise<void> {
  try {
    const counted = landed((await target.push(payload)).action);

    if (counted) {
      outcome[counted] += 1;
    }
  } catch (error) {
    failed(payload, target, { outcome, error });
  }
}

function failed<Payload>(
  payload: Payload,
  target: PushTurn<Payload>,
  push: { outcome: MirrorOutcome; error: unknown },
): void {
  const { outcome, error } = push;

  if (target.later && target.again?.(error)) {
    target.later.push(payload);

    return;
  }
  target.onFailure?.(target.idOf(payload));
  outcome.failed.push(
    `${target.idOf(payload)}: ${error instanceof Error ? error.message : String(error)}`,
  );
}

/** A `moved` document is the content of another identity arriving under this one: an update. */
function landed(
  action: PushAction | "moved",
): "created" | "updated" | "unchanged" | null {
  enforceTrue(
    action !== "duplicate",
    DuplicateContent,
    "duplicate, another document in the knowledge base holds the same content",
  );

  if (action === "marked_missing") {
    return null;
  }

  return action === "moved" ? "updated" : action;
}
