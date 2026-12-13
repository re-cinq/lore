// The order key of a document push, drawn from one Postgres sequence every lore-api process shares (specs/utopia-graph-mirror FR22.10, migration 0163), so pushes on overlapping pods are ordered by when each drew its number, not by their clocks.

import type { Pool } from "pg";
import { sequenceOrderKey } from "@re-cinq/lore-shared/utopia/mirror-document.js";
import {
  recordDocSetHeldBack,
  recordPushOrderFallback,
} from "@re-cinq/lore-shared/otel/metrics.js";

/** The prefix of the line a push logs when it goes unordered. */
export const PUSH_ORDER_FALLBACK = "[utopia-push-order]";

/** The next key of the shared sequence; when it cannot be read, no key, with a line and a count of it: the push is then not ordered, as before the key existed, so a broken ordering aid never stops a push or holds it back. */
export async function docPushOrder(
  pool: Pick<Pool, "query">,
  repo: string,
): Promise<string | undefined> {
  try {
    return await nextDocPushOrder(pool);
  } catch (error) {
    console.warn(
      `${PUSH_ORDER_FALLBACK} ${repo}: lore.utopia_doc_push_order unreadable, push not ordered: ${(error as Error).message}`,
    );
    recordPushOrderFallback(repo);

    return undefined;
  }
}

/** The prefix of the line a document's set write logs when its lock held it back. */
export const DOC_ORDER_HELD_BACK = "[utopia-doc-order]";

/** Logs and counts a document's set write its lock held back, as a push that drew a later number wrote the set. */
export function docSetHeldBack(
  repo: string,
): (path: string, held: string, recorded: string) => void {
  return (path, held, recorded) => {
    console.warn(
      `${DOC_ORDER_HELD_BACK} ${repo} ${path}: set not written, a push that drew a later number wrote it (held ${held}, recorded ${recorded})`,
    );
    recordDocSetHeldBack(repo);
  };
}

/** The next key of the shared sequence. */
export async function nextDocPushOrder(
  pool: Pick<Pool, "query">,
): Promise<string> {
  const { rows } = await pool.query<{ drawn: string }>(
    "SELECT nextval('lore.utopia_doc_push_order')::text AS drawn",
  );

  return sequenceOrderKey(rows[0].drawn);
}
