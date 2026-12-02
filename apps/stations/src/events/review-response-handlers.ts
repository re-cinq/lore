// How long a requested review waited for a person: a review request is remembered (the latest per pull request and reviewer), and the first approving or change-requesting review by a person records the wait as `lore_review_response_seconds`. A request for a team counts for any member who reviews first. Answered for every onboarded repo, whatever its `auto_review`.
import type { EventHandler } from "@re-cinq/lore-shared/project/events/drain-loop.js";
import { recordReviewResponse } from "@re-cinq/lore-shared/otel/metrics.js";
import { PlatformGitHub } from "@re-cinq/lore-shared/project/lib/platform-github.js";
import { githubInstallations } from "../outbound/queues.js";
import { getPool } from "@re-cinq/lore-shared/db/pg-pool.js";

export const REVIEW_RESPONSE_EVENTS: readonly string[] = [
  "github.pull_request.review_requested",
  "github.pull_request_review.submitted",
];

export interface ReviewRequestInput {
  repo: string;
  prNumber: number;
  reviewer: string;
  isTeam: boolean;
  requestedAt: string;
}

export interface ReviewRequestStore {
  /** Keeps the latest request per pull request and reviewer. */
  recordRequest(request: ReviewRequestInput): Promise<void>;
  /** Takes the person's request made no later than `submittedAt` away and answers when it was made. */
  consumePersonRequest(
    repo: string,
    prNumber: number,
    reviewer: string,
    submittedAt: string,
  ): Promise<string | null>;
  /** The team requests made no later than `submittedAt`. */
  listTeamRequests(
    repo: string,
    prNumber: number,
    submittedAt: string,
  ): Promise<Array<{ team: string; requestedAt: string }>>;
  consumeTeamRequest(
    repo: string,
    prNumber: number,
    team: string,
    submittedAt: string,
  ): Promise<string | null>;
}

export interface ReviewResponseDeps {
  requests: ReviewRequestStore;
  isTeamMember(repo: string, teamSlug: string, login: string): Promise<boolean>;
}

const ANSWERING_STATES: readonly string[] = ["approved", "changes_requested"];

export function reviewResponseHandlers(
  deps: ReviewResponseDeps = productionDeps(),
): Map<string, EventHandler> {
  return new Map<string, EventHandler>([
    ["github.pull_request.review_requested", onRequested(deps)],
    ["github.pull_request_review.submitted", onSubmitted(deps)],
  ]);
}

function onRequested(deps: ReviewResponseDeps): EventHandler {
  return async (params) => {
    const request = toRequestInput(params);

    if (request) {
      await deps.requests.recordRequest(request);
    }
  };
}

function toRequestInput(p: Record<string, unknown>): ReviewRequestInput | null {
  const requestedReviewer = stringOrNull(p.requested_reviewer);
  const reviewer = requestedReviewer ?? stringOrNull(p.requested_team);

  return reviewer
    ? {
        repo: String(p.repo),
        prNumber: Number(p.pr_number),
        reviewer,
        isTeam: requestedReviewer === null,
        requestedAt: String(p.created_at),
      }
    : null;
}

function onSubmitted(deps: ReviewResponseDeps): EventHandler {
  return async (params) => {
    const review = answeringReview(params);

    if (!review) {
      return;
    }
    const requestedAt = await requestedAtFor(deps, review).catch(
      (error: unknown) => {
        // The metric must not fail the delivery: the review handler beside this one would be retried too.
        console.warn(
          `review response metric skipped for ${review.repo}#${review.prNumber}: ${String(error)}`,
        );

        return null;
      },
    );

    recordElapsed(review.repo, requestedAt, review.submittedAt);
  };
}

interface AnsweringReview {
  repo: string;
  prNumber: number;
  author: string;
  submittedAt: string;
}

function answeringReview(p: Record<string, unknown>): AnsweringReview | null {
  const author = stringOrNull(p.review_author) ?? "";
  const submittedAt = stringOrNull(p.submitted_at);

  if (
    !isHumanAnsweringReview(stringOrNull(p.review_state), author) ||
    !Number.isFinite(Date.parse(submittedAt ?? ""))
  ) {
    return null;
  }

  return {
    repo: String(p.repo),
    prNumber: Number(p.pr_number),
    author,
    submittedAt: submittedAt ?? "",
  };
}

function isHumanAnsweringReview(state: string | null, author: string): boolean {
  const answering = ANSWERING_STATES.includes((state ?? "").toLowerCase());

  return answering && Boolean(author) && !author.endsWith("[bot]");
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** The person's own request, else the request of a team they belong to. */
async function requestedAtFor(
  deps: ReviewResponseDeps,
  review: AnsweringReview,
): Promise<string | null> {
  const { repo, prNumber, author, submittedAt } = review;
  const own = await deps.requests.consumePersonRequest(
    repo,
    prNumber,
    author,
    submittedAt,
  );

  return own ?? teamRequestedAt(deps, review);
}

/** The request of the first requested team the author belongs to, made no later than the review. */
async function teamRequestedAt(
  { requests, isTeamMember }: ReviewResponseDeps,
  { repo, prNumber, author, submittedAt }: AnsweringReview,
): Promise<string | null> {
  const teams = await requests.listTeamRequests(repo, prNumber, submittedAt);

  for (const { team } of teams) {
    if (await isTeamMember(repo, team, author)) {
      return requests.consumeTeamRequest(repo, prNumber, team, submittedAt);
    }
  }

  return null;
}

function recordElapsed(
  repo: string,
  requestedAt: string | null,
  submittedAt: string,
): void {
  if (requestedAt === null) {
    return;
  }
  const seconds = (Date.parse(submittedAt) - Date.parse(requestedAt)) / 1000;

  if (Number.isFinite(seconds) && seconds >= 0) {
    recordReviewResponse(repo, seconds);
  }
}

function productionDeps(): ReviewResponseDeps {
  return { requests: pgRequests(), isTeamMember: githubTeamMember };
}

function pgRequests(): ReviewRequestStore {
  return {
    recordRequest: upsertRequest,
    consumePersonRequest,
    listTeamRequests: selectTeamRequests,
    consumeTeamRequest,
  };
}

async function upsertRequest(r: ReviewRequestInput): Promise<void> {
  await getPool().query(
    `INSERT INTO lore.review_requests (repo, pr_number, reviewer, is_team, requested_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (repo, pr_number, reviewer, is_team) DO UPDATE SET requested_at = EXCLUDED.requested_at`,
    [r.repo, r.prNumber, r.reviewer, r.isTeam, r.requestedAt],
  );
}

function consumePersonRequest(
  repo: string,
  prNumber: number,
  reviewer: string,
  submittedAt: string,
): Promise<string | null> {
  return deleteReturningRequestedAt(
    `DELETE FROM lore.review_requests
     WHERE repo = $1 AND pr_number = $2 AND reviewer = $3 AND NOT is_team AND requested_at <= $4
     RETURNING requested_at`,
    [repo, prNumber, reviewer, submittedAt],
  );
}

async function selectTeamRequests(
  repo: string,
  prNumber: number,
  submittedAt: string,
): Promise<Array<{ team: string; requestedAt: string }>> {
  const { rows } = await getPool().query<{
    reviewer: string;
    requested_at: Date;
  }>(
    `SELECT reviewer, requested_at FROM lore.review_requests
     WHERE repo = $1 AND pr_number = $2 AND is_team AND requested_at <= $3
     ORDER BY requested_at`,
    [repo, prNumber, submittedAt],
  );

  return rows.map((entry) => ({
    team: entry.reviewer,
    requestedAt: entry.requested_at.toISOString(),
  }));
}

function consumeTeamRequest(
  repo: string,
  prNumber: number,
  team: string,
  submittedAt: string,
): Promise<string | null> {
  return deleteReturningRequestedAt(
    `DELETE FROM lore.review_requests
     WHERE repo = $1 AND pr_number = $2 AND reviewer = $3 AND is_team AND requested_at <= $4
     RETURNING requested_at`,
    [repo, prNumber, team, submittedAt],
  );
}

async function deleteReturningRequestedAt(
  sql: string,
  values: readonly unknown[],
): Promise<string | null> {
  const { rows } = await getPool().query<{ requested_at: Date }>(sql, [
    ...values,
  ]);
  const first = rows.at(0);

  return first ? first.requested_at.toISOString() : null;
}

/** Whether a login is an active member of an org team, one GitHub call read with the installation of the repository's organisation; a failed lookup rejects. */
function githubTeamMember(
  repo: string,
  teamSlug: string,
  login: string,
): Promise<boolean> {
  return new PlatformGitHub(process.env, githubInstallations()).isTeamMember(
    repo,
    teamSlug,
    login,
  );
}
