/** How a definition-of-done verdict that found the ticket already resolved is written into a visit's failure detail. */
export const DOD_RESOLVED_PREFIX = "already resolved: ";

/** The resolved verdict's reason, read back off a visit's failure detail; null for a blocked verdict or no verdict at all. */
export function dodResolvedReason(
  failureDetail: string | null | undefined,
): string | null {
  return failureDetail?.startsWith(DOD_RESOLVED_PREFIX)
    ? failureDetail.slice(DOD_RESOLVED_PREFIX.length)
    : null;
}

/** Why the definition-of-done step hands a ticket back to a person, reported as the visit's outcome. */
export type UnclearReason =
  "story_unclear" | "rule_unclear" | "decision_needed";

const UNCLEAR_WORDS: Record<UnclearReason, string> = {
  story_unclear: "found the ticket's story unclear",
  rule_unclear: "found a rule the ticket depends on unclear",
  decision_needed: "needs a decision before the ticket can be built",
};

/** The outcome as an unclear reason; undefined for every other outcome. */
export function unclearReasonOf(
  outcome: string | null,
): UnclearReason | undefined {
  return isUnclearReason(outcome) ? outcome : undefined;
}

function isUnclearReason(outcome: string | null): outcome is UnclearReason {
  return outcome !== null && Object.hasOwn(UNCLEAR_WORDS, outcome);
}

/** What the definition-of-done step did with a ticket it handed back, as the issue comment says it. */
export function describeUnclear(reason: UnclearReason | undefined): string {
  return reason
    ? UNCLEAR_WORDS[reason]
    : "could not express this ticket as acceptance tests";
}
