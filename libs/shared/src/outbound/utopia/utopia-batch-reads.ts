// The batch read of pushed items of one reads instance: which sources Utopia refused the batch route for, each request sent through a gate, and what the reader makes of each item kept under the ids asked.

import {
  parseStoredBatch,
  type StoredContent,
} from "../../domain/utopia/read-shapes.js";
import type { Gate } from "../../lib/concurrency/gate.js";
import {
  firstThenLanes,
  splits,
  type Asking,
  type BatchAsk,
  type NoBatch,
  type Stop,
} from "./utopia-batch-lanes.js";
import { UtopiaError, type Requester } from "./utopia-client.js";
import type { UtopiaReads } from "./utopia-reads.js";

/** What one reads instance remembers of the refusals of the batch route: a 405 for every source, a 404 for one `<kb>/sources/<source>`. */
interface Refusals {
  all: boolean;
  sources: Set<string>;
}

/** The batch reads of one reads instance, each request of one sent through the gate it is made with. A missing item is listed under `missing`, never a 404. */
export function batchReader(
  request: Requester,
  token: string,
): (gate: Gate) => UtopiaReads["documentsByExternalIds"] {
  const refusals: Refusals = { all: false, sources: new Set() };

  return (through) => async (kbId, sourceId, externalIds, read) => {
    const source = `${kbId}/sources/${sourceId}`;
    const asking = stoppable(through, {
      send: (ids) => batchAnswer(request, token, source, ids),
      known: () => refused(refusals, source),
      note: (why) => remember(refusals, source, why),
    });
    const outcome =
      refused(refusals, source) ??
      (await batchedInto(asking, externalIds, read));

    return outcome instanceof Map ? outcome : null;
  };
}

export const ungated: Gate = (task) => task();

interface Route {
  send: BatchAsk;
  /** The refusal the reads already remember for the source. */
  known(): NoBatch | null;
  /** Remembers a refusal for the reads that follow. */
  note(why: NoBatch): void;
}

/** The requests of one batch read, each sent through the gate. A request is sent only if, once the gate lets it through, the read has not ended and the reads remember no refusal of the route, so a request that waited at the gate behind the one that found no route, or behind one that threw for good, is not sent. */
function stoppable(through: Gate, route: Route): Asking {
  const stop: Stop = { why: null };
  const ask: BatchAsk = (ids) =>
    through(() => {
      const ended = endedWith(stop) ?? route.known();

      return ended === null ? sent(route, stop, ids) : Promise.resolve(ended);
    });

  return { ask, stop };
}

/** One request sent, and what it means for the read before the gate lets the next request through: a refusal is remembered, so a 405 after a 404 still counts for every source, and ends the read, and a failure that splits no chunk ends it too. */
async function sent(
  route: Route,
  stop: Stop,
  ids: string[],
): Promise<StoredContent[] | NoBatch> {
  const answer = await route.send(ids).catch((failure: unknown): never => {
    stop.why ??= splits(failure, ids) ? null : "threw";
    throw failure;
  });

  if (typeof answer === "string") {
    route.note(answer);
    stop.why ??= answer;
  }

  return answer;
}

/** What a request not sent answers: why Utopia batched nothing, or a refusal nobody reads after a request threw. */
function endedWith(stop: Stop): NoBatch | null {
  return stop.why === "threw" ? "refused" : stop.why;
}

/** What `read` makes of each document of the ids, read in batches, or why Utopia batched nothing. The first chunk is read alone: it finds a Utopia without the route, and the size a request may hold, before the rest goes out in lanes. */
async function batchedInto<T>(
  asking: Asking,
  externalIds: readonly string[],
  read: (content: string) => T,
): Promise<Map<string, T> | NoBatch> {
  const found = new Map<string, T>();
  const ids = [...new Set(externalIds)];
  const askedAs = idsByTrimmed(ids);
  const outcome = await firstThenLanes(asking, ids, (documents) =>
    keepEach(found, documents, askedAs, read),
  );

  return typeof outcome === "string" ? outcome : found;
}

function refused(refusals: Refusals, source: string): NoBatch | null {
  return refusals.all || refusals.sources.has(source) ? "refused" : null;
}

function remember(refusals: Refusals, source: string, why: NoBatch): void {
  refusals.all ||= why === "no route";
  refusals.sources.add(source);
}

/** One request of the batch route under `/kbs/<kb>/sources/<source>`: its documents, or why it batched nothing. */
function batchAnswer(
  request: Requester,
  token: string,
  source: string,
  ids: string[],
): Promise<StoredContent[] | NoBatch> {
  return request<unknown>(`/kbs/${source}/documents/by-external-ids`, {
    token,
    json: { external_ids: ids },
  }).then(parseStoredBatch, noBatchOf);
}

/** Utopia trims each asked id and answers the trimmed one, so each trimmed id leads back to the ids asked. */
function idsByTrimmed(ids: readonly string[]): Map<string, string[]> {
  const askedAs = new Map<string, string[]>();

  ids.forEach((id) =>
    askedAs.set(id.trim(), [...(askedAs.get(id.trim()) ?? []), id]),
  );

  return askedAs;
}

/** What `read` makes of each document's content, under every asked id that trims to the id Utopia answered. */
function keepEach<T>(
  found: Map<string, T>,
  documents: StoredContent[],
  askedAs: Map<string, string[]>,
  read: (content: string) => T,
): void {
  documents.forEach(({ externalId, content }) => {
    const value = read(content);

    (askedAs.get(externalId) ?? []).forEach((id) => found.set(id, value));
  });
}

/** A 405 means this Utopia has no batch route, a 404 that it refused this source; anything else is thrown. */
function noBatchOf(failure: unknown): NoBatch {
  if (
    !(failure instanceof UtopiaError) ||
    (failure.status !== 404 && failure.status !== 405)
  ) {
    throw failure;
  }

  return failure.status === 405 ? "no route" : "refused";
}
