import { generateKeyPairSync } from "node:crypto";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const FLOOR_URL = "http://floor.test";
const HEAD_SHA = "sha-head-7";
const LORE_APP_ID = "100";
const REVIEWER_APP_ID = "200";
const LORE_KEY = newPemKey();
const REVIEWER_KEY = newPemKey();
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

const CHANGES_REQUESTED_OUTPUT = [
  "```REVIEW_FINDINGS",
  JSON.stringify({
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
  }),
  "```",
].join("\n");

const APPROVED_OUTPUT = [
  "```REVIEW_FINDINGS",
  JSON.stringify({
    verdict: "approved",
    summary: "Looks good",
    findings: [],
  }),
  "```",
].join("\n");

interface OrgLookup {
  owner: string;
  issuer: string | undefined;
}

interface RecordedReview {
  repo: string;
  authorization: string;
  event: string;
}

interface StationRunResult {
  report: Record<string, unknown>;
  orgLookups: OrgLookup[];
  reviews: RecordedReview[];
}

let resetPoolFn: (() => void) | undefined;

describe("post-review per-owner lore-reviewer resolution (FR-558, FR-596)", () => {
  beforeEach(() => {
    vi.resetModules();
    configureBaseEnv();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await resetPoolFn?.();
    resetPoolFn = undefined;
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-558",
  })(
    "resolves the reviewer installation via GET /orgs/{owner}/installation when LORE_REVIEWER_APP_INSTALLATION_ID is unset",
    async () => {
      const outcome = await runPostReview("secondary-org/app", {
        reviewOutput: CHANGES_REQUESTED_OUTPUT,
      });

      expect(outcome).toEqual({
        report: {
          outcome: "success",
          produced: {
            review_summary: "Changes requested, 1 finding",
            review_url: "https://github.com/secondary-org/app/pull/7",
          },
        },
        orgLookups: [{ owner: "secondary-org", issuer: REVIEWER_APP_ID }],
        reviews: [
          {
            repo: "secondary-org/app",
            authorization: "token ghs_inst_2002",
            event: "REQUEST_CHANGES",
          },
        ],
      });
    },
    60_000,
  );

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-558",
  })(
    "uses LORE_REVIEWER_APP_INSTALLATION_ID only for GITHUB_ORG and looks up other owners via GET /orgs/{owner}/installation",
    async () => {
      process.env.LORE_REVIEWER_APP_INSTALLATION_ID = "2001";

      const primary = await runPostReview("primary-org/app", {
        reviewOutput: CHANGES_REQUESTED_OUTPUT,
      });

      vi.resetModules();
      await resetPoolFn?.();
      resetPoolFn = undefined;
      vi.restoreAllMocks();

      const secondary = await runPostReview("secondary-org/app", {
        reviewOutput: CHANGES_REQUESTED_OUTPUT,
      });

      expect({ primary, secondary }).toEqual({
        primary: {
          report: {
            outcome: "success",
            produced: {
              review_summary: "Changes requested, 1 finding",
              review_url: "https://github.com/primary-org/app/pull/7",
            },
          },
          orgLookups: [],
          reviews: [
            {
              repo: "primary-org/app",
              authorization: "token ghs_inst_2001",
              event: "REQUEST_CHANGES",
            },
          ],
        },
        secondary: {
          report: {
            outcome: "success",
            produced: {
              review_summary: "Changes requested, 1 finding",
              review_url: "https://github.com/secondary-org/app/pull/7",
            },
          },
          orgLookups: [{ owner: "secondary-org", issuer: REVIEWER_APP_ID }],
          reviews: [
            {
              repo: "secondary-org/app",
              authorization: "token ghs_inst_2002",
              event: "REQUEST_CHANGES",
            },
          ],
        },
      });
    },
    60_000,
  );

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-596",
  })(
    "falls back to posting as Lore's own App without failing when GET /orgs/{owner}/installation returns 404",
    async () => {
      const outcome = await runPostReview("missing-org/app", {
        reviewOutput: APPROVED_OUTPUT,
      });

      expect(outcome).toEqual({
        report: {
          outcome: "success",
          produced: {
            review_summary: "Approved, 0 findings",
            review_url: "https://github.com/missing-org/app/pull/7",
          },
        },
        orgLookups: [{ owner: "missing-org", issuer: REVIEWER_APP_ID }],
        reviews: [
          {
            repo: "missing-org/app",
            authorization: "token ghs_inst_1003",
            event: "COMMENT",
          },
        ],
      });
    },
    60_000,
  );

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-558",
  })(
    "makes no installation lookup and posts as Lore's own App when the pull request was not opened by Lore's App",
    async () => {
      const outcome = await runPostReview("secondary-org/app", {
        reviewOutput: CHANGES_REQUESTED_OUTPUT,
        author: "alice",
      });

      expect(outcome).toEqual({
        report: {
          outcome: "success",
          produced: {
            review_summary: "Changes requested, 1 finding",
            review_url: "https://github.com/secondary-org/app/pull/7",
          },
        },
        orgLookups: [],
        reviews: [
          {
            repo: "secondary-org/app",
            authorization: "token ghs_inst_1002",
            event: "REQUEST_CHANGES",
          },
        ],
      });
    },
    60_000,
  );
});

function newPemKey(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

  return privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

function configureBaseEnv(): void {
  delete process.env.GITHUB_TOKEN;
  delete process.env.GITHUB_APP_INSTALLATION_ID;
  delete process.env.LORE_REVIEWER_APP_INSTALLATION_ID;
  process.env.GITHUB_ORG = "primary-org";
  process.env.GITHUB_APP_ID = LORE_APP_ID;
  process.env.GITHUB_APP_PRIVATE_KEY = LORE_KEY;
  process.env.LORE_REVIEWER_APP_ID = REVIEWER_APP_ID;
  process.env.LORE_REVIEWER_APP_PRIVATE_KEY = REVIEWER_KEY;
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.LORE_DB_HOST = "post-review-test-db.invalid";
  process.env.LORE_DB_PORT = "5432";
  process.env.LORE_DB_NAME = "lore";
  process.env.LORE_DB_USER = "lore";
}

async function runPostReview(
  repo: string,
  opts: { reviewOutput: string; author?: string },
): Promise<StationRunResult> {
  const poolModule = await import("@re-cinq/lore-shared/db/pg-pool.js");

  poolModule.initPool();
  resetPoolFn = poolModule.resetPool;
  stubDb();

  const orgLookups: OrgLookup[] = [];
  const reviews: RecordedReview[] = [];
  let resolveReport: (report: Record<string, unknown>) => void = () => {};
  const reportPromise = new Promise<Record<string, unknown>>((resolve) => {
    resolveReport = resolve;
  });

  globalThis.fetch = createStationFetch({
    repo,
    author: opts.author ?? "lore-agent[bot]",
    reviewOutput: opts.reviewOutput,
    orgLookups,
    reviews,
    onReport: resolveReport,
  });

  const { startPostReviewStation } = await import("./station.js");
  const station = startPostReviewStation();

  try {
    const report = await reportPromise;

    return { report, orgLookups, reviews };
  } finally {
    await station.stop();
  }
}

function stubDb(): void {
  const installations = new Map<string, string>([
    ["primary-org", "1001"],
    ["secondary-org", "1002"],
    ["missing-org", "1003"],
  ]);

  vi.spyOn(pg.Pool.prototype, "query").mockImplementation(((
    sql: unknown,
    params?: unknown[],
  ) => {
    const text = String(sql);

    if (text.includes("lore.github_installations")) {
      const account = String(params?.[0] ?? "").toLowerCase();
      const id = installations.get(account);

      return Promise.resolve({
        rows: id ? [installationRow(account, id)] : [],
        rowCount: id ? 1 : 0,
      });
    }

    return Promise.resolve({ rows: [], rowCount: 0 });
  }) as never);
}

function installationRow(accountLogin: string, installationId: string) {
  const at = new Date("2026-09-10T20:00:00.000Z");

  return {
    installation_id: installationId,
    account_login: accountLogin,
    account_type: "Organization",
    repository_selection: "all",
    suspended_at: null,
    installed_at: at,
    updated_at: at,
  };
}

function createStationFetch(opts: {
  repo: string;
  author: string;
  reviewOutput: string;
  orgLookups: OrgLookup[];
  reviews: RecordedReview[];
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
    repo: string;
    reviewOutput: string;
    onReport: (report: Record<string, unknown>) => void;
  },
  takeClaim: () => boolean,
): Response {
  const visitId = "visit-reviewer-1";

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
        {
          name: "pr_url",
          kind: "value",
          value: `https://github.com/${opts.repo}/pull/7`,
        },
        { name: "head_sha", kind: "value", value: HEAD_SHA },
        {
          name: "review_output",
          kind: "file",
          url: `${FLOOR_URL}/blobs/review-output`,
        },
      ],
    });
  }

  return handleFloorRest(url, bodyText, {
    visitId,
    reviewOutput: opts.reviewOutput,
    onReport: opts.onReport,
  });
}

function handleFloorRest(
  url: URL,
  bodyText: string,
  opts: {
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
      runId: "run-reviewer-1",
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
    return recordFloorReport(bodyText, onReport);
  }

  if (url.pathname === "/events/evt-1/fail") {
    return recordFloorFailure(bodyText, onReport);
  }

  return new Response("not found", { status: 404 });
}

function recordFloorReport(
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  const parsed = JSON.parse(bodyText) as {
    payload?: { report?: Record<string, unknown> };
  };

  onReport(parsed.payload?.report ?? {});

  return jsonResponse({ ok: true }, 201);
}

function recordFloorFailure(
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  const parsed = JSON.parse(bodyText) as { error?: string };

  onReport({ outcome: "station_failed", error: parsed.error ?? "unknown" });

  return new Response(null, { status: 204 });
}

function handleGithub(
  url: URL,
  req: {
    method: string;
    accept: string;
    authorization: string;
    bodyText: string;
  },
  opts: {
    repo: string;
    author: string;
    orgLookups: OrgLookup[];
    reviews: RecordedReview[];
  },
): Response {
  if (req.method === "GET") {
    return handleGithubGet(url.pathname, req, opts);
  }

  return handleGithubWrite(url.pathname, req, opts);
}

function handleGithubGet(
  pathname: string,
  req: { accept: string; authorization: string },
  opts: { repo: string; author: string; orgLookups: OrgLookup[] },
): Response {
  if (pathname === "/app") {
    return jsonResponse({ slug: "lore-agent" });
  }

  const orgMatch = /^\/orgs\/([^/]+)\/installation$/.exec(pathname);

  if (orgMatch) {
    return handleOrgInstallationLookup(
      orgMatch[1],
      req.authorization,
      opts.orgLookups,
    );
  }

  return handleRepoGithubGet(pathname, req.accept, opts);
}

function handleRepoGithubGet(
  pathname: string,
  accept: string,
  opts: { repo: string; author: string },
): Response {
  if (pathname === `/repos/${opts.repo}/pulls/7`) {
    return pullOrDiffResponse(opts.repo, accept, opts.author);
  }

  if (
    pathname === `/repos/${opts.repo}/collaborators/${opts.author}/permission`
  ) {
    return jsonResponse({ permission: "write" });
  }

  return handleBranchAndCheckGet(pathname, opts.repo);
}

function handleBranchAndCheckGet(pathname: string, repo: string): Response {
  if (pathname === `/repos/${repo}/rules/branches/main`) {
    return jsonResponse([
      {
        type: "pull_request",
        parameters: { required_approving_review_count: 1 },
      },
    ]);
  }

  if (pathname === `/repos/${repo}/branches/main/protection`) {
    return jsonResponse({ message: "Branch not protected" }, 404);
  }

  if (pathname === `/repos/${repo}/commits/${HEAD_SHA}/check-runs`) {
    return jsonResponse({ check_runs: [] });
  }

  return jsonResponse([]);
}

function handleOrgInstallationLookup(
  owner: string,
  authorization: string,
  orgLookups: OrgLookup[],
): Response {
  const issuer = jwtIssuer(authorization);

  orgLookups.push({ owner, issuer });

  if (issuer !== REVIEWER_APP_ID) {
    return jsonResponse({ message: "Unauthorized" }, 401);
  }

  const ids = new Map<string, number>([
    ["primary-org", 2001],
    ["secondary-org", 2002],
  ]);
  const id = ids.get(owner);

  if (!id) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  return jsonResponse({
    id,
    account: { login: owner, type: "Organization" },
    repository_selection: "all",
    suspended_at: null,
  });
}

function pullOrDiffResponse(
  repo: string,
  accept: string,
  author: string,
): Response {
  if (accept.includes("diff")) {
    return new Response("", { status: 200 });
  }

  return jsonResponse({
    number: 7,
    title: "Lore PR",
    state: "open",
    draft: false,
    html_url: `https://github.com/${repo}/pull/7`,
    head: { ref: "lore/feat", sha: HEAD_SHA },
    base: { ref: "main" },
    user: { id: 1, login: author },
  });
}

function handleGithubWrite(
  pathname: string,
  req: { authorization: string; bodyText: string },
  opts: { repo: string; reviews: RecordedReview[] },
): Response {
  const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
    pathname,
  );

  if (tokenMatch) {
    return jsonResponse(
      {
        token: `ghs_inst_${tokenMatch[1]}`,
        expires_at: "2099-01-01T00:00:00Z",
      },
      201,
    );
  }

  if (pathname === `/repos/${opts.repo}/pulls/7/reviews`) {
    const body = JSON.parse(req.bodyText) as { event?: string };

    opts.reviews.push({
      repo: opts.repo,
      authorization: req.authorization,
      event: body.event ?? "",
    });

    return jsonResponse({ id: opts.reviews.length }, 200);
  }

  return jsonResponse({ id: 1 }, 201);
}

function jwtIssuer(authorization: string): string | undefined {
  const token = authorization.replace(/^Bearer\s+/i, "");
  const payload = token.split(".")[1];

  if (!payload) {
    return undefined;
  }
  const parsed = JSON.parse(
    Buffer.from(payload, "base64url").toString("utf8"),
  ) as { iss?: string | number };

  return parsed.iss === undefined ? undefined : String(parsed.iss);
}

async function resolveRequest(
  input: string | URL | Request,
  init: RequestInit = {},
): Promise<{
  method: string;
  url: string;
  accept: string;
  authorization: string;
  bodyText: string;
}> {
  const accept = headerOf(init.headers, "accept");
  const authorization = headerOf(init.headers, "authorization");

  if (input instanceof Request) {
    return resolveFromRequest(input, init.method, accept, authorization);
  }

  return {
    method: (init.method ?? "GET").toUpperCase(),
    url: input.toString(),
    accept,
    authorization,
    bodyText: typeof init.body === "string" ? init.body : "",
  };
}

async function resolveFromRequest(
  input: Request,
  overrideMethod: string | undefined,
  initAccept: string,
  initAuth: string,
): Promise<{
  method: string;
  url: string;
  accept: string;
  authorization: string;
  bodyText: string;
}> {
  return {
    method: (overrideMethod ?? input.method).toUpperCase(),
    url: input.url,
    accept: initAccept || input.headers.get("accept") || "",
    authorization: initAuth || input.headers.get("authorization") || "",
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
