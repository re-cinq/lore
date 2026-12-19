/** What lore-api last said is the oldest adapter release it serves (specs/npx-install FR-033), kept for the life of the process. */

import {
  adapterTooOldLine,
  isBelowOldestServed,
} from "@re-cinq/lore-shared/oldest-served-adapter.js";

let oldestServed: string | null = null;

/** Keeps the header's value; an answer without one leaves what an earlier answer said. */
export function recordOldestAdapter(headerValue: string | null): void {
  oldestServed = headerValue?.trim() || oldestServed;
}

export function forgetOldestAdapter(): void {
  oldestServed = null;
}

/** The line to answer a tool call with, or null while the adapter is not below the oldest release served (or nothing is known yet). */
export function adapterRefusal(
  adapterVersion: string | undefined,
): string | null {
  return oldestServed &&
    adapterVersion &&
    isBelowOldestServed(adapterVersion, oldestServed)
    ? adapterTooOldLine(adapterVersion, oldestServed)
    : null;
}
