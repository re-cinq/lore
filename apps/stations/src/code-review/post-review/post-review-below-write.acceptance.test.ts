import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { initPool, resetPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { startPostReviewStation } from "./station.js";

const FLOOR_URL = "http://floor.test";
const REPO = "acme/app";
const PR_URL = `https://github.com/${REPO}/pull/7`;
const HEAD_SHA = "sha-head-7";
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

const DIFF_TEXT = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,4 @@",
  " export function a() {",
  "+  const x = 1;",
  "   return 1;",
  " }",
].join("\n");

const APPROVED_OUTPUT = `\`\`\`REVIEW_FINDINGS\n${JSON.stringify({
  verdict: "approved",
  summary: "Looks clean",
  findings: [
    {
      path: "src/a.ts",
      line: 2,
      label: "nit",
      subject: "unused binding",
    },
  ],
})}\n\`\`\``;

const CHANGES_REQUESTED_OUTPUT = `\`\`\`REVIEW_FINDINGS\n${JSON.stringify({
  verdict: "changes_requested",
  summary: "One defect",
  findings: [
    {
      path: "src/a.ts",
      line: 2,
      label: "issue",
      decoration: "blocking",
      subject: "null deref",
    },
  ],
})}\n\`\`\``;

let permissionStatus: number | undefined;
let noAuthor = false;

interface PostedReview {
  event: string;
  body: string;
}

interface PostedCheckRun {
  name: string;
  status: string;
  conclusion?: string;
}

interface StationOutcome {
  report: Record<string, unknown>;
  reviews: PostedReview[];
  comments: string[];
  checkRuns: PostedCheckRun[];
}

describe("post-review comment-only enforcement for below-write runs (FR-092)", () => {
  beforeEach(() => {
    configureEnv();
    initPool();
    stubDb();
  });

  afterEach(() => {
    permissionStatus = undefined;
    noAuthor = false;
    vi.restoreAllMocks();
    resetPool();
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-092",
  })(
    "posts findings of an approved below-write review run as a comment, never as an approving review or a passing check",
    async () => {
      const outcome = await runPostReview({
        authorId: 456,
        authorLogin: "fork-contributor",
        reviewOutput: APPROVED_OUTPUT,
      });

      expect({
        reportOutcome: outcome.report.outcome,
        hasCommentOrCommentReview:
          outcome.reviews.length + outcome.comments.length > 0,
        nonCommentReviewEvents: outcome.reviews
          .map((r) => r.event)
          .filter((event) => event !== "COMMENT"),
        passingChecks: outcome.checkRuns.filter(
          (check) => check.conclusion === "success",
        ),
      }).toEqual({
        reportOutcome: "success",
        hasCommentOrCommentReview: true,
        nonCommentReviewEvents: [],
        passingChecks: [],
      });
    },
    60_000,
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-092",
  })(
    "posts findings of a changes_requested below-write review run as a comment, never as a blocking review or a passing check",
    async () => {
      const outcome = await runPostReview({
        authorId: 456,
        authorLogin: "fork-contributor",
        reviewOutput: CHANGES_REQUESTED_OUTPUT,
      });

      expect({
        reportOutcome: outcome.report.outcome,
        hasCommentOrCommentReview:
          outcome.reviews.length + outcome.comments.length > 0,
        nonCommentReviewEvents: outcome.reviews
          .map((r) => r.event)
          .filter((event) => event !== "COMMENT"),
        passingChecks: outcome.checkRuns.filter(
          (check) => check.conclusion === "success",
        ),
      }).toEqual({
        reportOutcome: "success",
        hasCommentOrCommentReview: true,
        nonCommentReviewEvents: [],
        passingChecks: [],
      });
    },
    60_000,
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-092",
  })(
    "keeps posting an approving review and passing check when the review starter has write permission on an unprotected branch",
    async () => {
      const outcome = await runPostReview({
        authorId: 789,
        authorLogin: "maintainer",
        reviewOutput: APPROVED_OUTPUT,
      });

      expect({
        reportOutcome: outcome.report.outcome,
        reviewEvents: outcome.reviews.map((r) => r.event),
        checkConclusions: outcome.checkRuns.map((check) => check.conclusion),
      }).toEqual({
        reportOutcome: "success",
        reviewEvents: ["APPROVE"],
        checkConclusions: ["success"],
      });
    },
    60_000,
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-092",
  })(
    "posts no approving review and no passing check when GitHub's permission lookup for the author fails",
    async () => {
      permissionStatus = 500;

      const outcome = await runPostReview({
        authorId: 456,
        authorLogin: "fork-contributor",
        reviewOutput: APPROVED_OUTPUT,
      });

      expect({
        approvingReviews: outcome.reviews.filter((r) => r.event === "APPROVE"),
        passingChecks: outcome.checkRuns.filter(
          (check) => check.conclusion === "success",
        ),
      }).toEqual({ approvingReviews: [], passingChecks: [] });
    },
    60_000,
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-092",
  })(
    "posts no approving review and no passing check for a pull request GitHub returns with no author",
    async () => {
      noAuthor = true;

      const outcome = await runPostReview({
        authorId: 456,
        authorLogin: "fork-contributor",
        reviewOutput: APPROVED_OUTPUT,
      });

      expect({
        approvingReviews: outcome.reviews.filter((r) => r.event === "APPROVE"),
        passingChecks: outcome.checkRuns.filter(
          (check) => check.conclusion === "success",
        ),
      }).toEqual({ approvingReviews: [], passingChecks: [] });
    },
    60_000,
  );
});

function configureEnv(): void {
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_APP_PRIVATE_KEY;
  delete process.env.GITHUB_APP_INSTALLATION_ID;
  process.env.GITHUB_TOKEN = "ghp_test_token";
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.LORE_DB_HOST = "post-review-test-db.invalid";
  process.env.LORE_DB_PORT = "5432";
  process.env.LORE_DB_NAME = "lore";
  process.env.LORE_DB_USER = "lore";
}

function stubDb(): void {
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation((async (
    sql: unknown,
    params?: unknown[],
  ) => {
    const text = String(sql);

    if (text.includes("FROM lore.repos")) {
      return {
        rows: [
          {
            id: "repo-1",
            full_name: REPO,
            github_id: "2002",
            settings: { auto_review: true, review_below_write: true },
          },
        ],
        rowCount: 1,
      };
    }

    if (text.includes("FROM lore.run_starts")) {
      const runId = String(params?.[0] ?? "");
      const actorGithubId = runId.includes("789") ? "789" : "456";

      return {
        rows: [
          {
            run_id: runId,
            start_kind: "event",
            actor_github_id: actorGithubId,
            github_repo_id: "2002",
          },
        ],
        rowCount: 1,
      };
    }

    return { rows: [], rowCount: 0 };
  }) as never);
}

async function runPostReview(input: {
  authorId: number;
  authorLogin: string;
  reviewOutput: string;
}): Promise<StationOutcome> {
  const reviews: PostedReview[] = [];
  const comments: string[] = [];
  const checkRuns: PostedCheckRun[] = [];
  let resolveReport: (report: Record<string, unknown>) => void = () => {};
  const reportPromise = new Promise<Record<string, unknown>>((resolve) => {
    resolveReport = resolve;
  });

  globalThis.fetch = createStationFetch({
    ...input,
    reviews,
    comments,
    checkRuns,
    onReport: resolveReport,
  });
  const station = startPostReviewStation();

  try {
    const report = await reportPromise;

    return { report, reviews, comments, checkRuns };
  } finally {
    await station.stop();
  }
}

function createStationFetch(opts: {
  authorId: number;
  authorLogin: string;
  reviewOutput: string;
  reviews: PostedReview[];
  comments: string[];
  checkRuns: PostedCheckRun[];
  onReport: (report: Record<string, unknown>) => void;
}): typeof fetch {
  let claimed = false;
  const takeClaim = () => {
    const hit = !claimed;

    claimed = true;

    return hit;
  };

  return async (input, init) => {
    const req = await resolveRequest(input, init);
    const url = new URL(req.url);

    if (url.hostname === "floor.test") {
      return handleFloor(url, req.bodyText, opts, takeClaim);
    }

    if (url.hostname === "api.github.com") {
      return handleGithub(url, req, opts);
    }

    return new Response("not found", { status: 404 });
  };
}

function handleFloor(
  url: URL,
  bodyText: string,
  opts: {
    authorId: number;
    reviewOutput: string;
    onReport: (report: Record<string, unknown>) => void;
  },
  takeClaim: () => boolean,
): Response {
  const runId = `run-bw-${opts.authorId}`;
  const visitId = `visit-bw-${opts.authorId}`;

  if (url.pathname === "/events/claim") {
    return jsonResponse(
      takeClaim()
        ? [{ id: "evt-1", name: "station_run.dispatch", payload: { visitId } }]
        : [],
    );
  }

  if (url.pathname === `/station-runs/${visitId}/brief`) {
    return jsonResponse({
      visitId,
      iteration: 1,
      deadlineMinutes: 10,
      token: "visit-token",
      needs: [
        { name: "pr_url", kind: "value", value: PR_URL },
        { name: "head_sha", kind: "value", value: HEAD_SHA },
        { name: "started_by", kind: "value", value: `event:${opts.authorId}` },
        {
          name: "review_output",
          kind: "file",
          url: `${FLOOR_URL}/blobs/review-output`,
        },
      ],
    });
  }

  return handleFloorRest(url, bodyText, { ...opts, runId, visitId });
}

function handleFloorRest(
  url: URL,
  bodyText: string,
  opts: {
    runId: string;
    visitId: string;
    reviewOutput: string;
    onReport: (report: Record<string, unknown>) => void;
  },
): Response {
  if (url.pathname === "/blobs/review-output") {
    return new Response(opts.reviewOutput, { status: 200 });
  }

  if (url.pathname === `/station-runs/${opts.visitId}`) {
    return jsonResponse({
      id: opts.visitId,
      runId: opts.runId,
      nodeId: "post-review",
      agentSettings: null,
      report: null,
      cost: null,
    });
  }

  if (url.pathname === "/station-runs") {
    return jsonResponse({ items: [], nextCursor: null });
  }

  return handleFloorEvents(url, bodyText, opts.onReport);
}

function handleFloorEvents(
  url: URL,
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  if (url.pathname === "/events/evt-1/ack") {
    return new Response(null, { status: 204 });
  }

  if (url.pathname === "/events") {
    return reportFloorEvent(bodyText, onReport);
  }

  if (url.pathname === "/events/evt-1/fail") {
    return failFloorEvent(bodyText, onReport);
  }

  return new Response("not found", { status: 404 });
}

function reportFloorEvent(
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  const parsed = JSON.parse(bodyText) as {
    payload?: { report?: Record<string, unknown> };
  };

  onReport(parsed.payload?.report ?? {});

  return jsonResponse({ ok: true }, 201);
}

function failFloorEvent(
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  const parsed = JSON.parse(bodyText) as { error?: string };

  onReport({ outcome: "station_failed", error: parsed.error ?? "unknown" });

  return new Response(null, { status: 204 });
}

function handleGithub(
  url: URL,
  req: { method: string; accept: string; bodyText: string },
  opts: {
    authorId: number;
    authorLogin: string;
    reviews: PostedReview[];
    comments: string[];
    checkRuns: PostedCheckRun[];
  },
): Response {
  if (req.method !== "GET") {
    return recordGithubPost(url.pathname, req.bodyText, opts);
  }

  return handleGithubGet(url.pathname, req.accept, opts);
}

function handleGithubGet(
  pathname: string,
  accept: string,
  opts: { authorId: number; authorLogin: string },
): Response {
  if (pathname === `/repos/${REPO}/pulls/7`) {
    return pullOrDiffResponse(accept, opts);
  }

  if (pathname === `/user/${opts.authorId}`) {
    return jsonResponse({ id: opts.authorId, login: opts.authorLogin });
  }

  if (
    pathname === `/repos/${REPO}/collaborators/${opts.authorLogin}/permission`
  ) {
    return collaboratorPermissionResponse(opts.authorId);
  }

  return defaultGithubGet(pathname);
}

function pullOrDiffResponse(
  accept: string,
  opts: { authorId: number; authorLogin: string },
): Response {
  if (accept.includes("diff")) {
    return new Response(DIFF_TEXT, {
      status: 200,
      headers: { "content-type": "text/plain" },
    });
  }

  return jsonResponse({
    number: 7,
    title: "External PR",
    state: "open",
    draft: false,
    html_url: PR_URL,
    head: { ref: "feat/external", sha: HEAD_SHA },
    base: { ref: "main" },
    user: noAuthor ? null : { id: opts.authorId, login: opts.authorLogin },
  });
}

function collaboratorPermissionResponse(authorId: number): Response {
  if (permissionStatus) {
    return jsonResponse({ message: "upstream failure" }, permissionStatus);
  }

  return jsonResponse({
    permission: authorId === 789 ? "write" : "read",
  });
}

function defaultGithubGet(pathname: string): Response {
  if (pathname === `/repos/${REPO}/branches/main/protection`) {
    return jsonResponse({ message: "Branch not protected" }, 404);
  }

  if (pathname === `/repos/${REPO}/commits/${HEAD_SHA}/check-runs`) {
    return jsonResponse({ check_runs: [] });
  }

  return jsonResponse([]);
}

function recordGithubPost(
  pathname: string,
  bodyText: string,
  opts: {
    reviews: PostedReview[];
    comments: string[];
    checkRuns: PostedCheckRun[];
  },
): Response {
  if (pathname === `/repos/${REPO}/pulls/7/reviews`) {
    return recordPostedReview(bodyText, opts.reviews);
  }

  if (pathname === `/repos/${REPO}/issues/7/comments`) {
    const body = JSON.parse(bodyText) as { body?: string };

    opts.comments.push(body.body ?? "");

    return jsonResponse({ id: opts.comments.length }, 201);
  }

  if (pathname === `/repos/${REPO}/check-runs`) {
    const body = JSON.parse(bodyText) as PostedCheckRun;

    opts.checkRuns.push(body);

    return jsonResponse({ id: opts.checkRuns.length }, 201);
  }

  return jsonResponse({ id: 1 }, 201);
}

function recordPostedReview(
  bodyText: string,
  reviews: PostedReview[],
): Response {
  const body = JSON.parse(bodyText) as { event?: string; body?: string };

  reviews.push({ event: body.event ?? "", body: body.body ?? "" });

  return jsonResponse({ id: reviews.length }, 200);
}

async function resolveRequest(
  input: string | URL | Request,
  init: RequestInit = {},
): Promise<{ method: string; url: string; accept: string; bodyText: string }> {
  const accept = headerOf(init.headers, "accept");

  if (input instanceof Request) {
    return resolveFromRequest(input, init.method, accept);
  }

  return {
    method: (init.method ?? "GET").toUpperCase(),
    url: input.toString(),
    accept,
    bodyText: typeof init.body === "string" ? init.body : "",
  };
}

async function resolveFromRequest(
  input: Request,
  overrideMethod: string | undefined,
  initAccept: string,
): Promise<{ method: string; url: string; accept: string; bodyText: string }> {
  return {
    method: (overrideMethod ?? input.method).toUpperCase(),
    url: input.url,
    accept: initAccept || input.headers.get("accept") || "",
    bodyText: await input.clone().text(),
  };
}

function headerOf(headers: HeadersInit | undefined, name: string): string {
  if (!headers) {
    return "";
  }

  return new Headers(headers).get(name) ?? "";
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
