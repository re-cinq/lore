import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { initPool, resetPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import { startPostReviewStation } from "./station.js";

const FLOOR_URL = "http://floor.test";
const SECONDARY_ORG = "secondary-org";
const REPO = `${SECONDARY_ORG}/app`;
const PR_URL = `https://github.com/${REPO}/pull/7`;
const HEAD_SHA = "sha-head-7";
const SECONDARY_INSTALLATION_ID = "81111111";
const FALLBACK_INSTALLATION_ID = "99999999";
const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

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

const APPROVED_OUTPUT = [
  "```REVIEW_FINDINGS",
  JSON.stringify({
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
  }),
  "```",
].join("\n");

describe("post-review per-owner installation routing (FR-557)", () => {
  beforeEach(() => {
    configureEnv();
    initPool();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetPool();
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-557",
  })(
    "checks PR author permission through the repository owner's recorded installation rather than GITHUB_APP_INSTALLATION_ID",
    async () => {
      const installations = await seedInstallations();

      stubDb(installations);
      const outcome = await runPostReview();

      expect({
        reportOutcome: outcome.report.outcome,
        permissionAuths: outcome.permissionAuths,
        reviewEvents: outcome.reviews.map((entry) => entry.event),
      }).toEqual({
        reportOutcome: "success",
        permissionAuths: [`token ghs_inst_${SECONDARY_INSTALLATION_ID}`],
        reviewEvents: ["COMMENT"],
      });
    },
    60_000,
  );

  it("posts only a comment, never an approval, when the owner's installation reports read though the fallback installation would report write", async () => {
    stubDb(await seedInstallations());
    const outcome = await runPostReview({
      permission: (auth) =>
        auth === `token ghs_inst_${FALLBACK_INSTALLATION_ID}`
          ? "write"
          : "read",
    });

    expect({
      permissionAuths: outcome.permissionAuths,
      reviewEvents: outcome.reviews.map((entry) => entry.event),
    }).toEqual({
      permissionAuths: [`token ghs_inst_${SECONDARY_INSTALLATION_ID}`],
      reviewEvents: ["COMMENT"],
    });
  }, 60_000);
});

async function seedInstallations(): Promise<InMemoryGithubInstallations> {
  const store = new InMemoryGithubInstallations(() => INSTALLED_AT);

  await store.upsert({
    installationId: SECONDARY_INSTALLATION_ID,
    accountLogin: SECONDARY_ORG,
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });

  return store;
}

function configureEnv(): void {
  delete process.env.GITHUB_TOKEN;
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
  process.env.GITHUB_APP_INSTALLATION_ID = FALLBACK_INSTALLATION_ID;
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.LORE_DB_HOST = "post-review-installations.invalid";
  process.env.LORE_DB_PORT = "5432";
  process.env.LORE_DB_NAME = "lore";
  process.env.LORE_DB_USER = "lore";
}

function stubDb(installations: InMemoryGithubInstallations): void {
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation((async (
    sql: unknown,
    params?: unknown[],
  ) => answerDbQuery(installations, String(sql), params ?? [])) as never);
}

async function answerDbQuery(
  installations: InMemoryGithubInstallations,
  text: string,
  params: unknown[],
) {
  if (text.includes("lore.github_installations")) {
    return queryInstallation(installations, text, params);
  }

  if (text.includes("FROM lore.repos")) {
    return repoQueryRows();
  }

  if (text.includes("FROM lore.run_starts")) {
    return runStartQueryRows(String(params[0] ?? ""));
  }

  return { rows: [], rowCount: 0 };
}

async function queryInstallation(
  installations: InMemoryGithubInstallations,
  text: string,
  params: unknown[],
) {
  const found = text.includes("lower(account_login) = lower($1)")
    ? await installations.findByAccount(String(params[0] ?? ""))
    : null;
  const rows = found
    ? [
        {
          installation_id: found.installationId,
          account_login: found.accountLogin,
          account_type: found.accountType,
          repository_selection: found.repositorySelection,
          suspended_at: found.suspendedAt,
          installed_at: found.installedAt,
          updated_at: found.updatedAt,
        },
      ]
    : [];

  return { rows, rowCount: rows.length };
}

function repoQueryRows() {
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

function runStartQueryRows(runId: string) {
  return {
    rows: [
      {
        run_id: runId,
        start_kind: "event",
        actor_github_id: "456",
        github_repo_id: "2002",
      },
    ],
    rowCount: 1,
  };
}

async function runPostReview(
  opts: { permission?: (auth: string) => string } = {},
): Promise<{
  report: Record<string, unknown>;
  permissionAuths: string[];
  reviews: Array<{ event: string }>;
}> {
  const permissionAuths: string[] = [];
  const reviews: Array<{ event: string }> = [];
  let resolveReport: (report: Record<string, unknown>) => void = () => {};
  const reportPromise = new Promise<Record<string, unknown>>((resolve) => {
    resolveReport = resolve;
  });

  globalThis.fetch = createStationFetch({
    permissionAuths,
    reviews,
    permission: opts.permission ?? (() => "read"),
    onReport: resolveReport,
  });
  const station = startPostReviewStation();

  try {
    const report = await reportPromise;

    return { report, permissionAuths, reviews };
  } finally {
    await station.stop();
  }
}

function createStationFetch(opts: {
  permissionAuths: string[];
  reviews: Array<{ event: string }>;
  permission: (auth: string) => string;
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
      return handleFloor(url, req.bodyText, opts.onReport, takeClaim);
    }

    if (url.hostname === "api.github.com") {
      return handleGithub(url.pathname, req, opts);
    }

    return new Response("not found", { status: 404 });
  };
}

async function resolveRequest(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<{
  method: string;
  url: string;
  accept: string;
  auth: string;
  bodyText: string;
}> {
  if (input instanceof Request) {
    return resolveRequestObject(input, init);
  }

  return {
    method: requestMethod(init, "GET"),
    url: input.toString(),
    accept: headerOf(init?.headers, "accept"),
    auth: headerOf(init?.headers, "authorization"),
    bodyText: initBodyText(init),
  };
}

async function resolveRequestObject(
  input: Request,
  init: RequestInit | undefined,
) {
  return {
    method: requestMethod(init, input.method),
    url: input.url,
    accept: requestHeader(input, init, "accept"),
    auth: requestHeader(input, init, "authorization"),
    bodyText: await input.clone().text(),
  };
}

function requestMethod(
  init: RequestInit | undefined,
  fallback: string,
): string {
  return (init?.method ?? fallback).toUpperCase();
}

function requestHeader(
  input: Request,
  init: RequestInit | undefined,
  name: string,
): string {
  const override = headerOf(init?.headers, name);

  return override || (input.headers.get(name) ?? "");
}

function headerOf(headers: HeadersInit | undefined, name: string): string {
  if (!headers) {
    return "";
  }

  return new Headers(headers).get(name) ?? "";
}

function initBodyText(init: RequestInit | undefined): string {
  return typeof init?.body === "string" ? init.body : "";
}

function handleFloor(
  url: URL,
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
  takeClaim: () => boolean,
): Response {
  const visitId = "visit-inst-456";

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
        { name: "started_by", kind: "value", value: "event:456" },
        {
          name: "review_output",
          kind: "file",
          url: `${FLOOR_URL}/blobs/review-output`,
        },
      ],
    });
  }

  return handleFloorRest(url, bodyText, visitId, onReport);
}

function handleFloorRest(
  url: URL,
  bodyText: string,
  visitId: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  if (url.pathname === "/blobs/review-output") {
    return new Response(APPROVED_OUTPUT, { status: 200 });
  }

  if (url.pathname === `/station-runs/${visitId}`) {
    return jsonResponse({
      id: visitId,
      runId: "run-inst-456",
      nodeId: "post-review",
      agentSettings: null,
      report: null,
      cost: null,
    });
  }

  if (url.pathname === "/station-runs") {
    return jsonResponse({ items: [], nextCursor: null });
  }

  return handleFloorEvents(url.pathname, bodyText, onReport);
}

function handleFloorEvents(
  pathname: string,
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  if (pathname === "/events/evt-1/ack") {
    return new Response(null, { status: 204 });
  }

  if (pathname === "/events") {
    return acceptReportEvent(bodyText, onReport);
  }

  if (pathname === "/events/evt-1/fail") {
    return failVisitEvent(bodyText, onReport);
  }

  return new Response("not found", { status: 404 });
}

function acceptReportEvent(
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  const parsed = JSON.parse(bodyText) as {
    payload?: { report?: Record<string, unknown> };
  };
  const payload = parsed.payload;

  onReport(payload ? (payload.report ?? {}) : {});

  return jsonResponse({ ok: true }, 201);
}

function failVisitEvent(
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  const parsed = JSON.parse(bodyText) as { error?: string };

  onReport({ outcome: "station_failed", error: parsed.error ?? "unknown" });

  return new Response(null, { status: 204 });
}

function handleGithub(
  pathname: string,
  req: { method: string; accept: string; auth: string; bodyText: string },
  opts: {
    permissionAuths: string[];
    reviews: Array<{ event: string }>;
    permission: (auth: string) => string;
  },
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

  if (req.method !== "GET") {
    return handleGithubWrite(pathname, req.bodyText, opts.reviews);
  }

  return handleGithubGet(pathname, req, opts);
}

function handleGithubWrite(
  pathname: string,
  bodyText: string,
  reviews: Array<{ event: string }>,
): Response {
  if (pathname === `/repos/${REPO}/pulls/7/reviews`) {
    const body = JSON.parse(bodyText) as { event?: string };

    reviews.push({ event: body.event ?? "" });

    return jsonResponse({ id: reviews.length }, 200);
  }

  return jsonResponse({ id: 1 }, 201);
}

function handleGithubGet(
  pathname: string,
  req: { accept: string; auth: string },
  opts: { permissionAuths: string[]; permission: (auth: string) => string },
): Response {
  if (pathname === `/repos/${REPO}/pulls/7`) {
    return pullGetResponse(req.accept);
  }

  if (pathname === `/repos/${REPO}/collaborators/fork-contributor/permission`) {
    opts.permissionAuths.push(req.auth);

    return jsonResponse({ permission: opts.permission(req.auth) });
  }

  return staticGithubGet(pathname);
}

function pullGetResponse(accept: string): Response {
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
    user: { id: 456, login: "fork-contributor" },
  });
}

function staticGithubGet(pathname: string): Response {
  const routes = new Map<string, () => Response>([
    ["/user/456", () => jsonResponse({ id: 456, login: "fork-contributor" })],
    [
      `/repos/${REPO}/branches/main/protection`,
      () => jsonResponse({ message: "Branch not protected" }, 404),
    ],
    [
      `/repos/${REPO}/commits/${HEAD_SHA}/check-runs`,
      () => jsonResponse({ check_runs: [] }),
    ],
    ["/app", () => jsonResponse({ slug: "lore-app" })],
  ]);

  return routes.get(pathname)?.() ?? jsonResponse([]);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
