// What the Utopia adapter of the knowledge layer's write side answers per key (specs/utopia-graph-mirror FR21.18): a key landed when none of its items failed, and a key whose write rejected is named failed, the rest still written.

import { errorMessage } from "../../lib/error-classify.js";
import {
  NOTHING_WRITTEN,
  addOutcomes,
  type KnowledgeWriteOutcome,
} from "../../outbound/project/knowledge/knowledge-write.js";
import {
  mirrorFailure,
  pushDocuments,
  type DocumentMirrorDeps,
  type KeyedOutcome,
  type MirrorOutcome,
} from "./push-items.js";

/** A key whose write rejected, a ledger read or a sweep that failed, is named failed with the reason, and the next one is still written. */
export async function settled(
  keys: readonly string[],
  run: () => Promise<KeyedOutcome[]>,
): Promise<KeyedOutcome[]> {
  try {
    return await run();
  } catch (error) {
    return keys.map((key) => ({
      key,
      outcome: {
        items: 1,
        created: 0,
        updated: 0,
        unchanged: 0,
        failed: [`${key}: ${errorMessage(error)}`],
      },
    }));
  }
}

export async function keyedAs(
  key: string,
  pushed: Promise<MirrorOutcome>,
): Promise<KeyedOutcome[]> {
  return [{ key, outcome: await pushed }];
}

export function pushedAs(
  key: string,
  deps: DocumentMirrorDeps,
  document: Parameters<DocumentMirrorDeps["push"]>[0],
): Promise<KeyedOutcome[]> {
  return keyedAs(key, pushDocuments(deps, [document]));
}

/** A key landed when none of its items failed; else it is named with the first item that did not. */
export function fromKeyed(
  keyed: readonly KeyedOutcome[],
): KnowledgeWriteOutcome {
  return keyed.reduce<KnowledgeWriteOutcome>((sum, { key, outcome }) => {
    const reason = mirrorFailure(outcome);

    return addOutcomes(sum, {
      landed: reason === null ? [key] : [],
      failed: reason === null ? [] : [{ key, reason }],
      created: outcome.created,
      updated: outcome.updated,
      unchanged: outcome.unchanged,
    });
  }, NOTHING_WRITTEN);
}
