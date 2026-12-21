// What a judged wait reports as produced values: the CI feedback it declares and the round brief stored as a file, which is how the next agent is handed the failing checks, review findings and people's threads.

import {
  roundBriefOf,
  type BriefPeopleReview,
  type BriefPeopleThread,
  type CiFeedback,
  type ReviewFeedback,
  type RoundHandoff,
} from "@re-cinq/lore-shared/ci-wait/round-brief.js";
import type { ParkedReport } from "./sweep-contract.js";

interface BlobStore {
  put(bytes: Uint8Array, mime: string): Promise<{ hash: string }>;
}

/** What the wait already knows of its run's rounds. */
export interface BriefRound {
  handoff: RoundHandoff | null;
  /** A green verdict here overwrites a brief an earlier red verdict left in the bag. */
  clearsBrief: boolean;
}

/** The feedback values a wait station declares, and the round brief stored as a file; the reason stays with the outcome that routes on it. A verdict that names no failed check and carries no review findings produces nothing unless a prior brief in the bag must be cleared. */
export async function producedOf(
  { blobs }: { blobs: BlobStore },
  judged: ParkedReport,
  round: BriefRound,
): Promise<Record<string, string>> {
  const values = feedbackValuesOf(judged);
  const brief = briefTextOf(values, judged, round);
  const read = readReviewsOf(judged);

  if (brief === null) {
    return { ...values, ...read };
  }
  const stored = await blobs.put(
    new TextEncoder().encode(brief),
    "text/markdown",
  );

  return { ...values, ...read, round_brief: stored.hash };
}

function briefTextOf(
  values: FeedbackValues,
  judged: ParkedReport,
  round: BriefRound,
): string | null {
  const feedback = feedbackOf(values);
  const review = reviewOf(judged);

  const people = peopleOf(judged);

  if (feedback || review || people.hasAny) {
    return roundBriefOf({
      feedback,
      review,
      ...people,
      handoff: round.handoff,
    });
  }

  return round.clearsBrief ? "" : null;
}

function peopleOf({ args }: ParkedReport) {
  const people = parsedList<BriefPeopleThread>(args.people_threads);
  const peopleReviews = parsedList<BriefPeopleReview>(args.people_reviews);

  return {
    people,
    peopleReviews,
    hasAny: people.length + peopleReviews.length > 0,
  };
}

/** The ids of the body reviews this brief hands the fix, kept on the visit so a later wait knows the fix read them. */
function readReviewsOf(judged: ParkedReport): { people_review_ids?: string } {
  const ids = peopleOf(judged).peopleReviews.map(({ reviewId }) => reviewId);

  return ids.length > 0 ? { people_review_ids: JSON.stringify(ids) } : {};
}

function parsedList<Item>(raw: unknown): Item[] {
  if (typeof raw !== "string") {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    return Array.isArray(parsed) ? (parsed as Item[]) : [];
  } catch {
    return [];
  }
}

const FEEDBACK_VALUES = [
  "ci_feedback_sha",
  "ci_failed_checks",
  "ci_failure_summary",
  "review_feedback_sha",
] as const;

type FeedbackValues = Partial<Record<(typeof FEEDBACK_VALUES)[number], string>>;

function feedbackValuesOf(judged: ParkedReport): FeedbackValues {
  return Object.fromEntries(
    FEEDBACK_VALUES.flatMap((name) =>
      typeof judged.args[name] === "string" ? [[name, judged.args[name]]] : [],
    ),
  );
}

function feedbackOf(values: FeedbackValues): CiFeedback | null {
  const { ci_feedback_sha: sha, ci_failed_checks: failedChecks } = values;

  return sha && failedChecks
    ? { sha, failedChecks, summary: values.ci_failure_summary ?? "" }
    : null;
}

function reviewOf({ args }: ParkedReport): ReviewFeedback | null {
  const { review_feedback_sha: sha, review_feedback: findings } = args;

  return typeof sha === "string" && typeof findings === "string"
    ? { sha, findings }
    : null;
}
