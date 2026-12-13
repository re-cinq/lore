// The order of a document's set writes (specs/utopia-graph-mirror FR22.10): two pushes of one document can reach its write lock in another order than they were called in, so the lock records the order key of the push that writes the set, before its first request to Utopia, and a push whose key sorts before it writes no set and records no phases over it. A push draws its key from a sequence every process shares at its start, so the key orders the draws, not the calls and not revisions of the document; a push with no key is never held back.

import type { PushedItemLedger } from "./mirror-document.js";

/** The order key of a push drawn from a sequence every process shares (lore-api draws it from Postgres): `seq:` and the number, zero-padded, so keys compare as strings. */
export function sequenceOrderKey(drawn: string | number | bigint): string {
  return `seq:${String(drawn).padStart(19, "0")}`;
}

/** The key recorded for the document's set when a push that drew a later number wrote it than the push that drew `began`, which is then overtaken; none otherwise. A push that has no key, as a deletion or a push whose sequence read failed, is never overtaken. */
export async function overtakenBy(
  ledger: PushedItemLedger,
  path: string,
  began: string | undefined,
): Promise<string | undefined> {
  if (began === undefined) {
    return undefined;
  }
  const [recorded = ""] = await ledger.pushedFor(beganKey(path));

  return recorded > began ? recorded : undefined;
}

/** Records, through the ledger the write lock holds, when the push that wrote the document's set began. */
export async function recordBegan(
  ledger: PushedItemLedger,
  path: string,
  began: string | undefined,
): Promise<void> {
  if (began !== undefined) {
    await ledger.record(beganKey(path), [began]);
  }
}

/** The ledger key that holds when the push that last wrote a document's set began: a leading `/`, which no repository path starts with. */
function beganKey(path: string): string {
  return `/edge-began:doc:${path}`;
}
