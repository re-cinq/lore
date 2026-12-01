import { generateKeyPairSync } from "node:crypto";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const FLOOR_URL = "http://floor.test";
const LORE_APP_ID = "100";
const REVIEWER_APP_ID = "200";
const LORE_KEY = newPemKey();
const REVIEWER_KEY = newPemKey();
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

interface OrgLookup {
  owner: string;
  issuer: string | undefined;
}

interface RecordedReview {
  repo: string;
  authorization: string;
  event: string;
}

interface AutoMergeResult {
  report: Record<string, unknown>;
  orgLookups: OrgLookup[];
  reviews: RecordedReview[];
  auditedEvents: string[];
}

let resetPoolFn: (() => void) | undefined;

describe("auto-merge per-owner lore-reviewer resolution (FR-558, FR-596)", () => {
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
    "resolves the reviewer installation per repository owner via GET /orgs/{owner}/installation when approving a Lore PR",
    async () => {
      const outcome = await runAutoMerge(
        "secondary-org/app",
        "lore-agent[bot]",
      );

      expect(outcome).toEqual({
        report: {
          outcome: "success",
          produced: { merge_state: "armed" },
        },
        orgLookups: [{ owner: "secondary-org", issuer: REVIEWER_APP_ID }],
        reviews: [
          {
            repo: "secondary-org/app",
            authorization: "token ghs_inst_2002",
            event: "APPROVE",
          },
        ],
        auditedEvents: ["auto_merge_armed", "lore_reviewer_approved"],
      });
    },
    60_000,
  );

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-596",
  })(
    "falls back to Lore's own App without failing when GET /orgs/{owner}/installation returns 404",
    async () => {
      process.env.LORE_REVIEWER_APP_INSTALLATION_ID = "2001";

      const outcome = await runAutoMerge("missing-org/app", "alice");

      expect(outcome).toEqual({
        report: {
          outcome: "success",
          produced: { merge_state: "armed" },
        },
        orgLookups: [{ owner: "missing-org", issuer: REVIEWER_APP_ID }],
        reviews: [
          {
            repo: "missing-org/app",
            authorization: "token ghs_inst_1003",
            event: "APPROVE",
          },
        ],
        auditedEvents: ["auto_merge_armed", "auto_merge_approved"],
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
  process.env.LORE_DB_HOST = "auto-merge-test-db.invalid";
  process.env.LORE_DB_PORT = "5432";
  process.env.LORE_DB_NAME = "lore";
  process.env.LORE_DB_USER = "lore";
}

async function runAutoMerge(
  repo: string,
  author: string,
): Promise<AutoMergeResult> {
  const poolModule = await import("@re-cinq/lore-shared/db/pg-pool.js");

  poolModule.initPool();
  resetPoolFn = poolModule.resetPool;

  const auditedEvents: string[] = [];

  stubDb(auditedEvents);

  const orgLookups: OrgLookup[] = [];
  const reviews: RecordedReview[] = [];
  let resolveReport: (report: Record<string, unknown>) => void = () => {};
  const reportPromise = new Promise<Record<string, unknown>>((resolve) => {
    resolveReport = resolve;
  });

  globalThis.fetch = createStationFetch({
    repo,
    author,
    orgLookups,
    reviews,
    onReport: resolveReport,
  });

  const { startAutoMergeStations } = await import("./station.js");
  const stations = startAutoMergeStations();

  try {
    const report = await reportPromise;

    return { report, orgLookups, reviews, auditedEvents };
  } finally {
    await Promise.all(stations.map((station) => station.stop()));
  }
}

function stubDb(auditedEvents: string[]): void {
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation(((
    sql: unknown,
    params?: unknown[],
  ) => {
    const text = String(sql);

    if (text.includes("lore.github_installations")) {
      return Promise.resolve(findInstallationResult(params));
    }

    if (text.includes("FROM lore.repos")) {
      return Promise.resolve({
        rows: [{ settings: { auto_merge: { enabled: true } } }],
        rowCount: 1,
      });
    }

    if (text.includes("INSERT INTO pipeline.audit_log")) {
      auditedEvents.push(String(params?.[0] ?? ""));
    }

    return Promise.resolve({ rows: [], rowCount: 0 });
  }) as never);
}

function findInstallationResult(params: unknown[] | undefined) {
  const installations = new Map<string, string>([
    ["primary-org", "1001"],
    ["secondary-org", "1002"],
    ["missing-org", "1003"],
  ]);
  const account = String(params?.[0] ?? "").toLowerCase();
  const id = installations.get(account);

  return id
    ? { rows: [installationRow(account, id)], rowCount: 1 }
    : { rows: [], rowCount: 0 };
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
    onReport: (report: Record<string, unknown>) => void;
  },
  takeClaim: () => boolean,
): Response {
  const visitId = "visit-automerge-1";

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
      ],
    });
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

  return new Response(null, { status: 404 });
}

function handleGithub(
  url: URL,
  req: { method: string; authorization: string; bodyText: string },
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
  req: { authorization: string },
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

  return handleRepoGithubGet(pathname, opts.repo, opts.author);
}

function handleRepoGithubGet(
  pathname: string,
  repo: string,
  author: string,
): Response {
  if (pathname === `/repos/${repo}/pulls/7`) {
    return pullResponse(repo, author);
  }

  const canned = staticRepoGet(pathname, repo);

  if (canned) {
    return canned;
  }

  return pathname.includes("/contents/")
    ? jsonResponse({ message: "Not Found" }, 404)
    : jsonResponse([]);
}

function staticRepoGet(pathname: string, repo: string): Response | undefined {
  const routes = new Map<string, () => Response>([
    [
      `/repos/${repo}`,
      () => jsonResponse({ default_branch: "main", full_name: repo }),
    ],
    [
      `/repos/${repo}/compare/main...lore%2Ffeat`,
      () => jsonResponse({ status: "identical", behind_by: 0, ahead_by: 1 }),
    ],
    [
      `/repos/${repo}/rules/branches/main`,
      () =>
        jsonResponse([
          {
            type: "pull_request",
            parameters: { required_approving_review_count: 1 },
          },
        ]),
    ],
    [
      `/repos/${repo}/branches/main/protection`,
      () => jsonResponse({ message: "Branch not protected" }, 404),
    ],
  ]);

  return routes.get(pathname)?.();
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

function pullResponse(repo: string, author: string): Response {
  return jsonResponse({
    number: 7,
    node_id: "PR_node_7",
    title: "PR 7",
    state: "open",
    draft: false,
    html_url: `https://github.com/${repo}/pull/7`,
    head: { ref: "lore/feat", sha: "sha-head-7" },
    base: { ref: "main" },
    user: { id: 1, login: author },
    auto_merge: null,
    body: "",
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

  if (pathname === "/graphql") {
    return jsonResponse({
      data: {
        enablePullRequestAutoMerge: { pullRequest: { id: "PR_node_7" } },
      },
    });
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
  authorization: string;
  bodyText: string;
}> {
  const authorization = headerOf(init.headers, "authorization");

  if (input instanceof Request) {
    return resolveFromRequest(input, init.method, authorization);
  }

  return {
    method: (init.method ?? "GET").toUpperCase(),
    url: input.toString(),
    authorization,
    bodyText: typeof init.body === "string" ? init.body : "",
  };
}

async function resolveFromRequest(
  input: Request,
  overrideMethod: string | undefined,
  initAuth: string,
): Promise<{
  method: string;
  url: string;
  authorization: string;
  bodyText: string;
}> {
  return {
    method: (overrideMethod ?? input.method).toUpperCase(),
    url: input.url,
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
