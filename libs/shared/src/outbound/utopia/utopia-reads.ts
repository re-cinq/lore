// Reading the mirror back: a repository's knowledge base searched, and pushed items fetched by the ids Lore pushed them under, one at a time or many in one request, all as the Lore person's token (`UTOPIA_TOKEN`), since a source's push key reads nothing.

import {
  parseSearchPage,
  parseStoredDocument,
  type SearchPage,
  type StoredDocument,
} from "../../domain/utopia/read-shapes.js";
import type { Gate } from "../../lib/concurrency/gate.js";
import { batchReader, ungated } from "./utopia-batch-reads.js";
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
  /** The live items under these ids, each item's content handed to `read` as its request is answered and only what `read` answers kept, {@link BATCH_IDS} ids a request: the first request alone, then up to {@link BATCH_LANES} at once; an id the base holds no live item under is absent from the map. A request that times out is asked again as two halves, down to {@link BATCH_FLOOR} ids, and one Utopia refuses as too large (413) down to a single id; the items already read are kept, and the rest of the read asks no more ids a request than the split found to work. Null when Utopia batched nothing, and the caller reads item by item: the reads remember a 404 for that knowledge base and source, and a 405 for every source, and ask the route for them no more. */
  documentsByExternalIds<T>(
    kbId: string,
    sourceId: string,
    externalIds: readonly string[],
    read: (content: string) => T,
  ): Promise<Map<string, T> | null>;
  /** The same read with each of its requests sent through `gate`, so a caller's gate counts every request of a batch read, not the read as one. It remembers the refusals of the batch route with `documentsByExternalIds`. Reads without it send a batch read's requests through no gate. */
  documentsByExternalIdsThrough?(
    gate: Gate,
  ): UtopiaReads["documentsByExternalIds"];
}

export { BATCH_FLOOR, BATCH_IDS, BATCH_LANES } from "./utopia-batch-lanes.js";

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
    documentsByExternalIds: batch(ungated),
    documentsByExternalIdsThrough: batch,
  };
}

/** A 404 reads as null: the base holds no live item under that id. */
export function nullWhenNotFound(failure: unknown): null {
  if (failure instanceof UtopiaError && failure.status === 404) {
    return null;
  }
  throw failure;
}
