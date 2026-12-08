// Reading the mirror back: a repository's knowledge base searched, and pushed items fetched by the ids Lore pushed them under, one at a time or many in one request, all as the Lore person's token (`UTOPIA_TOKEN`), since a source's push key reads nothing.

import {
  parseSearchPage,
  parseStoredBatch,
  parseStoredDocument,
  type SearchPage,
  type StoredContent,
  type StoredDocument,
} from "../../domain/utopia/read-shapes.js";
import {
  UtopiaError,
  utopiaRequester,
  type Requester,
  type UtopiaClientOptions,
  type UtopiaEnv,
} from "./utopia-client.js";

export interface SearchWindow {
  /** At most 50; Utopia refuses a window whose `offset + topK` passes 100. */
  topK: number;
  offset: number;
}

export interface UtopiaReads {
  search(kbId: string, q: string, window: SearchWindow): Promise<SearchPage>;
  /** Null when the base holds no live item under that id: never pushed, or tombstoned. */
  documentByExternalId(
    kbId: string,
    sourceId: string,
    externalId: string,
  ): Promise<StoredDocument | null>;
  /** The live items under these ids, each item's content handed to `read` as its request is answered and only what `read` answers kept, {@link BATCH_IDS} ids a request, one request after the other; an id the base holds no live item under is absent from the map. A request that times out is asked again as two halves, down to {@link BATCH_FLOOR} ids, and one Utopia refuses as too large (413) down to a single id; the items already read are kept, and the rest of the read asks no more ids a request than the split found to work. Null when Utopia batched nothing, and the caller reads item by item: the reads remember a 404 for that knowledge base and source, and a 405 for every source, and ask the route for them no more. */
  documentsByExternalIds<T>(
    kbId: string,
    sourceId: string,
    externalIds: readonly string[],
    read: (content: string) => T,
  ): Promise<Map<string, T> | null>;
}

/** How many ids one `by-external-ids` request asks for at most: Utopia takes 500, but reads every item before it answers, and fewer keep a request within its wait. */
export const BATCH_IDS = 200;

/** The fewest ids a request that timed out is split into halves from: a request of no more ids that times out throws. A request Utopia refuses as too large (413) is split down to one id. */
export const BATCH_FLOOR = 25;

/** Null on a deployment that was given no Utopia URL or no token to read it with. */
export function utopiaReadsFrom(
  env: UtopiaEnv,
  options: UtopiaClientOptions = {},
): UtopiaReads | null {
  if (!env.UTOPIA_API_URL || !env.UTOPIA_TOKEN) {
    return null;
  }

  return readsOver(
    utopiaRequester(env.UTOPIA_API_URL, options),
    env.UTOPIA_TOKEN,
  );
}

function readsOver(request: Requester, token: string): UtopiaReads {
  const batch = batchReader(request, token);

  return {
    search: async (kbId, q, window) =>
      parseSearchPage(
        await request<unknown>(`/kbs/${kbId}/search`, {
          token,
          json: { q, top_k: window.topK, offset: window.offset },
        }),
      ),
    documentByExternalId: (kbId, sourceId, externalId) =>
      request<unknown>(
        `/kbs/${kbId}/sources/${sourceId}/documents/by-external-id?external_id=${encodeURIComponent(externalId)}`,
        { token, method: "GET" },
      ).then(parseStoredDocument, nullWhenNotFound),
    documentsByExternalIds: batch,
  };
}

/** Why a batch request got no documents: this Utopia has no batch route (405), or the route refused this source (404: an old router's answer to an unknown route, or a source the base does not hold or cannot read). */
type NoBatch = "no route" | "refused";

/** What one reads instance remembers of the refusals of the batch route: a 405 for every source, a 404 for one `<kb>/sources/<source>`. */
interface Refusals {
  all: boolean;
  sources: Set<string>;
}

/** The batch read of one reads instance. A missing item is listed under `missing`, never a 404. */
function batchReader(
  request: Requester,
  token: string,
): UtopiaReads["documentsByExternalIds"] {
  const refusals: Refusals = { all: false, sources: new Set() };

  return async (kbId, sourceId, externalIds, read) => {
    const source = `${kbId}/sources/${sourceId}`;
    const ask = (ids: string[]) => batchAnswer(request, token, source, ids);
    const outcome =
      refused(refusals, source) ?? (await batchedInto(ask, externalIds, read));

    if (outcome instanceof Map) {
      return outcome;
    }
    remember(refusals, source, outcome);

    return null;
  };
}

/** What `read` makes of each document of the ids, read in batches, or why Utopia batched nothing. */
async function batchedInto<T>(
  ask: BatchAsk,
  externalIds: readonly string[],
  read: (content: string) => T,
): Promise<Map<string, T> | NoBatch> {
  const found = new Map<string, T>();
  const ids = [...new Set(externalIds)];
  const askedAs = idsByTrimmed(ids);
  const outcome = await readAll(
    ask,
    ids,
    (documents) => keepEach(found, documents, askedAs, read),
    BATCH_IDS,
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

type BatchAsk = (ids: string[]) => Promise<StoredContent[] | NoBatch>;

type Keep = (documents: StoredContent[]) => void;

/** Reads the ids chunk after chunk, `size` ids at first and, once a chunk had to be split, as many as the split found to work, each answer kept as it arrives: the size the read ends at, or why Utopia batched nothing. */
async function readAll(
  ask: BatchAsk,
  ids: string[],
  keep: Keep,
  size: number,
): Promise<number | NoBatch> {
  let worked = size;

  for (let at = 0; at < ids.length;) {
    const chunk = ids.slice(at, at + worked);
    const answered = await readChunk(ask, chunk, keep);

    if (typeof answered === "string") {
      return answered;
    }
    at += chunk.length;
    worked = answered < chunk.length ? answered : worked;
  }

  return worked;
}

/** One chunk, its documents kept as soon as they are answered: how many ids a request may hold, the whole chunk unless it had to be split, or why Utopia batched nothing. A chunk that timed out or that Utopia refused as too large is asked again as two halves, one after the other, the second at the size the first was read at. */
async function readChunk(
  ask: BatchAsk,
  ids: string[],
  keep: Keep,
): Promise<number | NoBatch> {
  const answer = await ask(ids).catch((failure: unknown) =>
    splitWhenTooMuch(failure, ids),
  );

  if (answer === "split") {
    return inHalves(ask, ids, keep);
  }

  if (typeof answer === "string") {
    return answer;
  }
  keep(answer);

  return ids.length;
}

async function inHalves(
  ask: BatchAsk,
  ids: string[],
  keep: Keep,
): Promise<number | NoBatch> {
  const half = Math.ceil(ids.length / 2);
  const first = await readChunk(ask, ids.slice(0, half), keep);

  return typeof first === "string"
    ? first
    : readAll(ask, ids.slice(half), keep, first);
}

/** "split" for a request that timed out holding more than {@link BATCH_FLOOR} ids, or that Utopia refused as too large holding more than one; anything else is thrown. */
function splitWhenTooMuch(failure: unknown, ids: string[]): "split" {
  const timedOutAboveFloor = timedOut(failure) && ids.length > BATCH_FLOOR;
  const tooLargeAboveOne = tooLarge(failure) && ids.length > 1;

  if (!timedOutAboveFloor && !tooLargeAboveOne) {
    throw failure;
  }

  return "split";
}

/** Utopia's answer to a batch whose documents together pass its budget. */
function tooLarge(failure: unknown): boolean {
  return failure instanceof UtopiaError && failure.status === 413;
}

/** What `AbortSignal.timeout` aborts a request with. */
function timedOut(failure: unknown): boolean {
  return failure instanceof Error && failure.name === "TimeoutError";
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

/** A 404 reads as null: the base holds no live item under that id. */
export function nullWhenNotFound(failure: unknown): null {
  if (failure instanceof UtopiaError && failure.status === 404) {
    return null;
  }
  throw failure;
}
