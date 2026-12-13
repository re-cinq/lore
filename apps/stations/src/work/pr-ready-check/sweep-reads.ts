// The sweep's reads of the repository and its pull requests, through one per-sweep repo cache: a sweep reads many PRs of the same repo, so the facade is built once and CI history is asked once rather than per PR.
import type { Project } from "@re-cinq/lore-shared";
import { loreReviewFeedbackOf } from "@re-cinq/lore-shared/review/lore-review.js";
import {
  reviewerIsTrusted,
  type ReviewerTrustDeps,
} from "@re-cinq/lore-shared/review/reviewer-is-trusted.js";
import type { ReviewThread } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import {
  pendingPeopleReviews,
  pendingPeopleThreads,
  type PeopleReview,
  type PeopleThread,
  type ReviewSettled,
} from "./people-threads.js";
import type { PrReadyCheckDeps } from "./sweep-contract.js";
import { threadReads } from "./thread-reads.js";

/** Both caches hold REPO facts across one sweep: a sweep reads many PRs of the same repo, so the facade is built once and CI history is asked once rather than per PR. */
export function sweepRepoCache<
  P extends {
    pulls: { ciConclusion(ref: string): Promise<string> };
    repo: { defaultBranch(): Promise<string> };
  },
>(
  projectFor: (repo: string) => Promise<P>,
): {
  projectOf: (repo: string) => Promise<P>;
  hasCiHistory: (repo: string) => Promise<boolean>;
} {
  const projectOf = perRepo(projectFor);

  return { projectOf, hasCiHistory: perRepo(ciHistoryProbe(projectOf)) };
}

/** Memoizes a per-repo read for the length of one sweep. The PROMISE is cached, not its value, so two PRs of the same repo asked concurrently still make one call. */
function perRepo<T>(
  read: (repo: string) => Promise<T>,
): (repo: string) => Promise<T> {
  const cache = new Map<string, Promise<T>>();

  return (repo: string) => {
    const cached = cache.get(repo) ?? read(repo);

    cache.set(repo, cached);

    return cached;
  };
}

// "This repo runs CI at all" — decided off the DEFAULT BRANCH, so a PR that has simply not started its checks yet is not mistaken for a repo that has no CI to wait for.
function ciHistoryProbe<
  P extends {
    pulls: { ciConclusion(ref: string): Promise<string> };
    repo: { defaultBranch(): Promise<string> };
  },
>(projectOf: (repo: string) => Promise<P>) {
  return async (repo: string) => {
    const project = await projectOf(repo);

    return (
      (await project.pulls.ciConclusion(await project.repo.defaultBranch())) !==
      "none"
    );
  };
}

/** The sweep's reads that go to the pull request itself. */
type PrReads = Pick<
  PrReadyCheckDeps,
  | "listPrCommits"
  | "listChecks"
  | "failedJob"
  | "listReviewThreads"
  | "filesChangedSince"
  | "replyToReviewComment"
  | "resolveReviewThread"
  | "prMergeable"
  | "prMergeState"
  | "prBehindBy"
  | "prDraft"
  | "loreReviewFeedback"
  | "prPeopleThreads"
  | "prPeopleReviews"
>;

/** The PR-side reads, all through one per-sweep repo cache. */
export function prReads(
  projectOf: (repo: string) => Promise<Pick<Project, "pulls" | "repo">>,
  trust: ReviewerTrustDeps = {},
): PrReads {
  const pull = sweepPullCache(projectOf);

  return {
    listPrCommits: pull.commits,
    listChecks: async (repo, ref) =>
      (await projectOf(repo)).pulls.listChecks(ref),
    failedJob: async (repo, jobId) =>
      (await projectOf(repo)).pulls.failedJob(jobId),
    prMergeable: async (repo, number) =>
      (await pull.get(repo, number))?.mergeable ?? null,
    prMergeState: async (repo, number) =>
      (await (await projectOf(repo)).pulls.getMergeability(number)).state,
    ...pullFacts(projectOf, pull),
    ...threadReads(projectOf),
    ...reviewReads(projectOf, pull, trust),
  };
}

type Pulls = Project["pulls"];

/** One sweep's reads of a pull request that the sweep never writes: each is asked once per pull request however many judges read it. Review threads are left out, because the sweep replies to and resolves them. */
interface SweepPullCache {
  get(repo: string, number: number): ReturnType<Pulls["get"]>;
  reviews(repo: string, number: number): ReturnType<Pulls["listReviews"]>;
  comments(repo: string, number: number): ReturnType<Pulls["listComments"]>;
  commits(repo: string, number: number): ReturnType<Pulls["listCommits"]>;
}

function sweepPullCache(
  projectOf: (repo: string) => Promise<Pick<Project, "pulls">>,
): SweepPullCache {
  return {
    get: perPull(async (repo, number) =>
      (await projectOf(repo)).pulls.get(number),
    ),
    reviews: perPull(async (repo, number) =>
      (await projectOf(repo)).pulls.listReviews(number),
    ),
    comments: perPull(async (repo, number) =>
      (await projectOf(repo)).pulls.listComments(number),
    ),
    commits: perPull(async (repo, number) =>
      (await projectOf(repo)).pulls.listCommits(number),
    ),
  };
}

/** Memoizes a pull request read for the length of one sweep, caching the promise as {@link perRepo} does. */
function perPull<T>(
  read: (repo: string, number: number) => Promise<T>,
): (repo: string, number: number) => Promise<T> {
  const cache = new Map<string, Promise<T>>();

  return (repo, number) => {
    const key = `${repo}#${number}`;
    const cached = cache.get(key) ?? read(repo, number);

    cache.set(key, cached);

    return cached;
  };
}

function reviewReads(
  projectOf: (repo: string) => Promise<Pick<Project, "pulls" | "repo">>,
  pull: SweepPullCache,
  trust: ReviewerTrustDeps,
): Pick<PrReads, "loreReviewFeedback" | "prPeopleThreads" | "prPeopleReviews"> {
  return {
    loreReviewFeedback: (repo, number) => loreReviewOf(pull, repo, number),
    prPeopleThreads: async (repo, number) =>
      trustedPeopleThreads(await projectOf(repo), pull, trust, {
        repo,
        number,
      }),
    prPeopleReviews: async (repo, number, readIds) =>
      trustedPeopleReviews(pull, trust, { repo, number, readIds }),
  };
}

function pullFacts(
  projectOf: (repo: string) => Promise<Pick<Project, "repo">>,
  pull: SweepPullCache,
): Pick<PrReads, "prBehindBy" | "prDraft"> {
  return {
    prBehindBy: async (repo, number) => {
      const found = await pull.get(repo, number);

      return found
        ? (await projectOf(repo)).repo.branchBehindBy(found.branch)
        : undefined;
    },
    prDraft: async (repo, number) => (await pull.get(repo, number))?.draft,
  };
}

async function loreReviewOf(
  pull: SweepPullCache,
  repo: string,
  number: number,
): Promise<string> {
  const [reviews, comments] = await Promise.all([
    pull.reviews(repo, number),
    pull.comments(repo, number),
  ]);

  return loreReviewFeedbackOf(reviews, comments);
}

async function trustedPeopleReviews(
  pull: SweepPullCache,
  trust: ReviewerTrustDeps,
  {
    repo,
    number,
    readIds,
  }: { repo: string; number: number; readIds?: readonly number[] },
): Promise<PeopleReview[]> {
  const [reviews, settled] = await Promise.all([
    pull.reviews(repo, number),
    reviewsSettledBy(pull, { repo, number }, readIds),
  ]);
  const trusted = await trustedLogins(
    trust,
    repo,
    reviews.map((review) => review.user),
  );

  return settled ? pendingPeopleReviews(reviews, trusted, settled) : [];
}

/** The reviews an earlier brief handed a fix, or, with no run to follow, the head commit's time; null for a pull request with no commit to read. */
async function reviewsSettledBy(
  pull: SweepPullCache,
  { repo, number }: { repo: string; number: number },
  readIds: readonly number[] | undefined,
): Promise<ReviewSettled | null> {
  if (readIds) {
    return { readIds: new Set(readIds) };
  }
  const headCommittedAt = (await pull.commits(repo, number)).at(-1)?.date;

  return headCommittedAt ? { headCommittedAt } : null;
}

async function trustedPeopleThreads(
  { pulls }: Pick<Project, "pulls">,
  pull: SweepPullCache,
  trust: ReviewerTrustDeps,
  { repo, number }: { repo: string; number: number },
): Promise<PeopleThread[]> {
  const [threads, comments] = await Promise.all([
    pulls.listReviewThreads(number),
    pull.comments(repo, number),
  ]);
  const trusted = await trustedLogins(
    trust,
    repo,
    threads.flatMap(lastAuthorOf),
  );

  return pendingPeopleThreads(threads, comments, trusted);
}

async function trustedLogins(
  trust: ReviewerTrustDeps,
  repo: string,
  logins: Iterable<string>,
): Promise<Set<string>> {
  const trusted = await Promise.all(
    [...new Set(logins)].map(async (login) =>
      (await reviewerIsTrusted(trust, repo, { login, association: "NONE" }))
        ? [login]
        : [],
    ),
  );

  return new Set(trusted.flat());
}

function lastAuthorOf(thread: ReviewThread): string[] {
  const last = thread.comments.at(-1);
  const author = last?.author;

  return author ? [author] : [];
}
