import { FloorRuns } from "../../outbound/project/runs/runs.js";
import { describe, expect, it } from "vitest";
import type { RunView } from "@re-cinq/floor-client";
import type {
  PullCommit,
  PullRef,
} from "../../outbound/project/pulls/pull-requests-port.js";
import {
  recordedFloor,
  type FloorRequest,
} from "../../outbound/floor/recorded-floor.js";
import {
  reviewOrRecheck,
  startReview,
  type ReviewStartDeps,
} from "./floor-review-start.js";

const PR_URL = "https://github.com/acme/app/pull/412";
const TARGET = { repo: "acme/app", prNumber: 412, autoReview: true };

const PULL: PullRef = {
  repo: "acme/app",
  number: 412,
  title: "External contribution",
  branch: "feat/external",
  state: "open",
  labels: [],
  url: PR_URL,
  author: "fork-contributor",
  draft: false,
  headSha: "sha-new",
  body: "",
};

const JUDGED_RUN: RunView = {
  id: "run-1",
  lineId: "code-review",
  lineHash: "hash",
  repo: "github.com/acme/app",
  subjectKey: `pr_url:${PR_URL}`,
  startItems: {
    pr_url: { kind: "value", ref: PR_URL, by: "lore" },
    head_sha: { kind: "value", ref: "sha-old", by: "lore" },
  },
  outcome: "success",
  reason: null,
  createdAt: "2026-09-30T09:00:00.000Z",
  finishedAt: "2026-09-30T10:00:00.000Z",
};

const COMMITS: PullCommit[] = [
  { sha: "sha-old", message: "first", date: "2026-09-30T09:00:00Z" },
  { sha: "sha-new", message: "second", date: "2026-09-30T09:30:00Z" },
];

function scene(
  runs: RunView[],
  authorMayBeReviewed: NonNullable<ReviewStartDeps["authorMayBeReviewed"]>,
): { deps: ReviewStartDeps; requests: FloorRequest[] } {
  const recorded = recordedFloor((request) => {
    if (request.path.startsWith("/assembly-runs?")) {
      const line = new URLSearchParams(request.path.split("?")[1]).get("line");

      return {
        items: line ? runs.filter((r) => r.lineId === line) : runs,
        nextCursor: null,
      };
    }

    if (request.path === "/blobs") {
      return { hash: "blob-1", size: 10 };
    }

    return { run: { ...JUDGED_RUN, id: "run-new" }, joined: false };
  });
  const deps: ReviewStartDeps = {
    floor: recorded.floor,
    runs: new FloorRuns(TARGET.repo, recorded.floor),
    pulls: {
      get: () => Promise.resolve(PULL),
      comment: () => Promise.resolve(),
      listCommits: () => Promise.resolve(COMMITS),
      listReviews: () => Promise.resolve([]),
      listComments: () => Promise.resolve([]),
      listReviewThreads: () => Promise.resolve([]),
      listChecks: () => Promise.resolve([]),
      netChange: () => Promise.resolve(null),
    },
    checks: { upsertCheckRun: () => Promise.resolve() },
    issues: { get: () => Promise.resolve(null) },
    uiUrl: "https://lore.test/",
    authorMayBeReviewed,
  };

  return { deps, requests: recorded.requests };
}

function started(requests: FloorRequest[]): string[] {
  return requests
    .filter((request) => request.path.endsWith("/start"))
    .map((request) => request.path);
}

describe("review starts for an author the repository does not review (FR-090)", () => {
  it("starts a re-check on a push when the author may be reviewed, the baseline the refusals below are measured against", async () => {
    const { deps, requests } = scene(
      [JUDGED_RUN],
      async (pr) => pr.author === "fork-contributor",
    );

    await reviewOrRecheck(deps, TARGET);

    expect(started(requests)).toEqual([
      "/assembly-lines/code-review-recheck/start",
    ]);
  });

  it("starts no re-check on a push to a pull request whose author may not be reviewed", async () => {
    const { deps, requests } = scene(
      [JUDGED_RUN],
      async (pr) => pr.author === "maintainer",
    );

    expect(await reviewOrRecheck(deps, TARGET)).toBeNull();
    expect(started(requests)).toEqual([]);
  });

  it("starts no review when the author lookup fails, and lets the error through", async () => {
    const { deps, requests } = scene([], () =>
      Promise.reject(new Error("GitHub answered 502")),
    );

    await expect(startReview(deps, TARGET)).rejects.toThrow(
      "GitHub answered 502",
    );
    expect(started(requests)).toEqual([]);
  });

  it("starts a review a person asked for by hand, whoever the author is and without asking", async () => {
    const { deps, requests } = scene([], () =>
      Promise.reject(new Error("the author gate was asked")),
    );

    await startReview(deps, { ...TARGET, forced: true });

    expect(started(requests)).toEqual(["/assembly-lines/code-review/start"]);
  });

  it("starts no re-check when the author lookup fails, and lets the error through", async () => {
    const { deps, requests } = scene([JUDGED_RUN], () =>
      Promise.reject(new Error("GitHub answered 502")),
    );

    await expect(reviewOrRecheck(deps, TARGET)).rejects.toThrow(
      "GitHub answered 502",
    );
    expect(started(requests)).toEqual([]);
  });
});
