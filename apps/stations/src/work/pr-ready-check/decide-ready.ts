import type {
  CiConclusion,
  ReviewThread,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";

/** What the sweep does with one parked run (specs/implementation-loop FR4). */
export type PrReadyVerdict =
  | { kind: "ready" }
  | {
      kind: "wait";
      reason:
        | "ci_pending"
        | "ci_not_started"
        | "ci_red_draft"
        | "address_in_flight"
        | "review_settling"
        | "ready_awaiting_merge";
    }
  // fix-review already answered changes_requested on this very head: another visit would see nothing new, so the pull request is left open for people
  | { kind: "parked"; reason: "review_declined"; outcome: "failed" }
  // outcome routes the walk (selectEdge), reason populates run.args; blocked reasons must have DIFFERENT outcomes (specs/implementation-loop FR3)
  | {
      kind: "blocked";
      reason:
        | "pr_conflicting"
        | "pr_behind"
        | "ci_red"
        | "review_changes_requested"
        | "review_changes_requested_by_people";
      outcome: "changes_requested";
    };

type BlockedReason = Extract<PrReadyVerdict, { kind: "blocked" }>["reason"];

const AWAIT_PR_OUTCOMES: Record<
  BlockedReason,
  "conflicting" | "behind" | "ci_red" | "review"
> = {
  pr_conflicting: "conflicting",
  pr_behind: "behind",
  ci_red: "ci_red",
  review_changes_requested: "review",
  review_changes_requested_by_people: "review",
};

/** await-pr routes each blocked reason to its own fix station. */
export function awaitPrOutcome(
  reason: BlockedReason,
): "conflicting" | "behind" | "ci_red" | "review" {
  return AWAIT_PR_OUTCOMES[reason];
}

export function isAwaitPrReason(reason: unknown): reason is BlockedReason {
  return typeof reason === "string" && Object.hasOwn(AWAIT_PR_OUTCOMES, reason);
}

export interface PrReadyInput {
  ci: CiConclusion;
  threads: readonly ReviewThread[];
  openReviewRunCount: number;
  /** Does this repo run checks at all? */
  hasCiHistory: boolean;
  /** GitHub's mergeability: false on a conflict, null while GitHub computes it. */
  mergeable: boolean | null;
  /** GitHub's `mergeable_state`: `behind` only when a branch rule asks the pull request to be up to date with its base. */
  mergeState: string;
  /** Commits main has that the branch lacks; GitHub reports `behind` only under a branch rule, so this is what tells the loop the branch is behind. */
  behindBy?: number;
  /** Lore's review verdict on the head, from its `lore/code-review` check. */
  review: "approved" | "changes_requested" | "none";
  /** fix-review already answered changes_requested on this head, so Lore's review alone no longer sends the pull request back to it. */
  fixReviewDeclined?: boolean;
  /** Red CI is acted on only once the pull request is ready for review; absent means not a draft. */
  draft?: boolean;
  /** Unresolved, current review threads whose last comment is by a trusted person; the reader computes them. */
  peopleThreads?: readonly { lastCommentAt: string }[];
  /** ISO time of the judgement, so the verdict stays pure. */
  now?: string;
}

const PEOPLE_THREAD_QUIET_MS = 5 * 60 * 1000;

/** Verdict for await-pr: the branch is put on main before anything else is read (a conflicted branch gets no CI at all), then hasCiHistory distinguishes "no checks configured" (green) from "not started" (pending). Changes Lore's own review asked for go to the fix like red CI does: GitHub keeps Lore from requesting changes on a pull request it opened, so no reply line ever answers them. */
export function decidePrReady(input: PrReadyInput): PrReadyVerdict {
  for (const verdictOf of VERDICT_ORDER) {
    const verdict = verdictOf(input);

    if (verdict) {
      return verdict;
    }
  }

  return { kind: "wait", reason: "ready_awaiting_merge" };
}

/** A conflict goes to the sync, which resolves it and returns to the wait; null otherwise. A branch behind main is judged last, once the pull request would otherwise be ready to merge (see decidePrReady). */
function syncVerdict(
  input: Pick<PrReadyInput, "mergeable">,
): PrReadyVerdict | null {
  return input.mergeable === false ? blocked("pr_conflicting") : null;
}

function blocked(
  reason:
    | "pr_conflicting"
    | "pr_behind"
    | "ci_red"
    | "review_changes_requested"
    | "review_changes_requested_by_people",
): PrReadyVerdict {
  return { kind: "blocked", reason, outcome: "changes_requested" };
}

/** The CI-only half of the verdict, or null to fall through to the thread check. */
function ciVerdict(input: CiState): PrReadyVerdict | null {
  if (input.ci !== "failure") {
    return ciWait(input);
  }

  return input.draft
    ? { kind: "wait", reason: "ci_red_draft" }
    : blocked("ci_red");
}

interface CiState {
  ci: CiConclusion;
  hasCiHistory: boolean;
  draft?: boolean;
}

/** CI still to come: running, or not started yet on a branch whose earlier pushes had checks. */
export function ciWait(
  input: CiState,
): { kind: "wait"; reason: "ci_pending" | "ci_not_started" } | null {
  if (input.ci === "pending") {
    return { kind: "wait", reason: "ci_pending" };
  }

  return input.ci === "none" && input.hasCiHistory
    ? { kind: "wait", reason: "ci_not_started" }
    : null;
}

/** Lore asked for changes on the head: the fix, unless a re-check of a newer push is still judging it. */
function reviewVerdict(
  input: Pick<
    PrReadyInput,
    "review" | "openReviewRunCount" | "fixReviewDeclined" | "peopleThreads"
  >,
): PrReadyVerdict | null {
  if (input.review !== "changes_requested") {
    return null;
  }

  if (input.fixReviewDeclined) {
    return (input.peopleThreads ?? []).length > 0
      ? null
      : { kind: "parked", reason: "review_declined", outcome: "failed" };
  }

  return input.openReviewRunCount > 0
    ? { kind: "wait", reason: "address_in_flight" }
    : blocked("review_changes_requested");
}

/** A person's thread left quiet for five minutes goes to the fix. */
function peopleVerdict(
  input: Pick<PrReadyInput, "peopleThreads" | "now">,
): PrReadyVerdict | null {
  const commentTimes = (input.peopleThreads ?? []).map((t) =>
    Date.parse(t.lastCommentAt),
  );

  if (commentTimes.length === 0) {
    return null;
  }

  return Date.parse(input.now ?? "") - Math.max(...commentTimes) >=
    PEOPLE_THREAD_QUIET_MS
    ? blocked("review_changes_requested_by_people")
    : { kind: "wait", reason: "review_settling" };
}

/** Open review threads with a re-check still running: the fix is already on its way. */
function addressVerdict(
  input: Pick<PrReadyInput, "threads" | "openReviewRunCount">,
): PrReadyVerdict | null {
  const hasUnresolved = input.threads.some(
    (t) => !t.isResolved && !t.isOutdated,
  );

  return hasUnresolved && input.openReviewRunCount > 0
    ? { kind: "wait", reason: "address_in_flight" }
    : null;
}

/** Judged last, once the pull request would otherwise be ready to merge. */
function behindVerdict(
  input: Pick<PrReadyInput, "mergeState" | "behindBy">,
): PrReadyVerdict | null {
  const isBehind = input.mergeState === "behind" || (input.behindBy ?? 0) > 0;

  return isBehind ? blocked("pr_behind") : null;
}

const VERDICT_ORDER: readonly ((
  input: PrReadyInput,
) => PrReadyVerdict | null)[] = [
  syncVerdict,
  ciVerdict,
  reviewVerdict,
  peopleVerdict,
  addressVerdict,
  behindVerdict,
];
