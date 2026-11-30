import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GITHUB_INSTALLATION_COLUMNS,
  type GithubInstallation,
} from "@re-cinq/lore-shared/models/github-installation.js";
import { toRow } from "@re-cinq/lore-shared/lib/row.js";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { hashToken } from "../../../work/tokens/mint-token.js";
import { buildServer } from "../../../app/build-server.js";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const BASE_NOW_MS = new Date("2026-11-20T10:00:00.000Z").getTime();
const INSTALLED_AT = new Date("2026-11-20T10:00:00.000Z");
const ADA_SESSION_TOKEN = "ada-session-token";
const ADA_AUTH = { authorization: `Bearer ${ADA_SESSION_TOKEN}` };

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();

let nowMs = BASE_NOW_MS;

interface StubInstallation {
  id: number;
  account: { login: string; type: string };
  repository_selection: string;
  suspended_at: string | null;
}

interface MembershipCheck {
  org: string;
  username: string;
  auth: string;
}

type MembershipState = "active" | "pending" | "upstream-error" | "garbled";

describe("POST /api/github/installations caller organization membership (FR-582)", () => {
  beforeEach(() => {
    nowMs += 600_000;
    vi.useFakeTimers({ now: nowMs, toFake: ["Date"] });
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("refuses POST /api/github/installations with 403 without recording when a signed-in person is not an active member of the allowlisted organization", async () => {
    process.env.GITHUB_ORG = "acme-corp";
    process.env.GITHUB_ORGS = "acme-corp, re-cinq, pending-org";

    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);
    const pool = installationsAndSessionPool(installations, nowMs);

    stubGithubApi(
      [
        {
          id: 81111111,
          account: { login: "re-cinq", type: "Organization" },
          repository_selection: "selected",
          suspended_at: null,
        },
        {
          id: 82222222,
          account: { login: "pending-org", type: "Organization" },
          repository_selection: "all",
          suspended_at: null,
        },
      ],
      {
        "acme-corp:ada": "active",
        "pending-org:ada": "pending",
      },
    );

    const server = buildServer(() => pool as never);
    const nonMember = await server.inject({
      method: "POST",
      url: "/api/github/installations",
      headers: ADA_AUTH,
      payload: { installation_id: 81111111 },
    });
    const pending = await server.inject({
      method: "POST",
      url: "/api/github/installations",
      headers: ADA_AUTH,
      payload: { installation_id: 82222222 },
    });

    expect({
      nonMemberStatus: nonMember.statusCode,
      nonMemberError: typeof errorField(nonMember.result),
      pendingStatus: pending.statusCode,
      pendingError: typeof errorField(pending.result),
      recorded: await installations.list(),
    }).toEqual({
      nonMemberStatus: 403,
      nonMemberError: "string",
      pendingStatus: 403,
      pendingError: "string",
      recorded: [],
    });
  });

  it("checks active organization membership via the installation token when a signed-in person connects an allowlisted organization and allows active members, personal accounts, and service tokens with 200", async () => {
    process.env.GITHUB_ORG = "acme-corp";
    process.env.GITHUB_ORGS = "acme-corp, re-cinq, ada";

    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);
    const pool = installationsAndSessionPool(installations, nowMs);
    const checks = stubGithubApi(
      [
        {
          id: 81111111,
          account: { login: "Re-Cinq", type: "Organization" },
          repository_selection: "selected",
          suspended_at: null,
        },
        {
          id: 83333333,
          account: { login: "ada", type: "User" },
          repository_selection: "all",
          suspended_at: null,
        },
        {
          id: 84444444,
          account: { login: "acme-corp", type: "Organization" },
          repository_selection: "all",
          suspended_at: null,
        },
      ],
      { "re-cinq:ada": "active" },
    );

    const server = buildServer(() => pool as never);
    const orgConnect = await server.inject({
      method: "POST",
      url: "/api/github/installations",
      headers: ADA_AUTH,
      payload: { installation_id: 81111111 },
    });
    const userConnect = await server.inject({
      method: "POST",
      url: "/api/github/installations",
      headers: ADA_AUTH,
      payload: { installation_id: 83333333 },
    });
    const serviceConnect = await server.inject({
      method: "POST",
      url: "/api/github/installations",
      headers: AUTH,
      payload: { installation_id: 84444444 },
    });
    const recorded = await installations.list();

    expect({
      orgStatus: orgConnect.statusCode,
      userStatus: userConnect.statusCode,
      serviceStatus: serviceConnect.statusCode,
      recordedIds: recorded.map((row) => row.installationId),
      membershipChecks: checks.map((check) => ({
        org: check.org.toLowerCase(),
        username: check.username,
        usedInstallationToken: check.auth.includes("ghs_inst_81111111"),
      })),
    }).toEqual({
      orgStatus: 200,
      userStatus: 200,
      serviceStatus: 200,
      recordedIds: ["84444444", "83333333", "81111111"],
      membershipChecks: [
        {
          org: "re-cinq",
          username: "ada",
          usedInstallationToken: true,
        },
      ],
    });
  });
  it("refuses POST /api/github/installations without recording when GitHub's membership check errors or answers without a membership state", async () => {
    process.env.GITHUB_ORG = "acme-corp";
    process.env.GITHUB_ORGS = "acme-corp, broken-org, garbled-org";

    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);
    const pool = installationsAndSessionPool(installations, nowMs);

    stubGithubApi(
      [
        {
          id: 85555555,
          account: { login: "broken-org", type: "Organization" },
          repository_selection: "all",
          suspended_at: null,
        },
        {
          id: 86666666,
          account: { login: "garbled-org", type: "Organization" },
          repository_selection: "all",
          suspended_at: null,
        },
      ],
      {
        "broken-org:ada": "upstream-error",
        "garbled-org:ada": "garbled",
      },
    );

    const server = buildServer(() => pool as never);
    const errored = await server.inject({
      method: "POST",
      url: "/api/github/installations",
      headers: ADA_AUTH,
      payload: { installation_id: 85555555 },
    });
    const garbled = await server.inject({
      method: "POST",
      url: "/api/github/installations",
      headers: ADA_AUTH,
      payload: { installation_id: 86666666 },
    });

    expect({
      erroredRefused: errored.statusCode >= 400,
      garbledStatus: garbled.statusCode,
      recorded: await installations.list(),
    }).toEqual({
      erroredRefused: true,
      garbledStatus: 403,
      recorded: [],
    });
  });

  it("refuses POST /api/github/installations with 401 without recording or asking GitHub when the bearer is a made-up token", async () => {
    process.env.GITHUB_ORG = "acme-corp";
    process.env.GITHUB_ORGS = "acme-corp";

    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);
    const pool = installationsAndSessionPool(installations, nowMs);
    const checks = stubGithubApi(
      [
        {
          id: 84444444,
          account: { login: "acme-corp", type: "Organization" },
          repository_selection: "all",
          suspended_at: null,
        },
      ],
      { "acme-corp:ada": "active" },
    );

    const server = buildServer(() => pool as never);
    const res = await server.inject({
      method: "POST",
      url: "/api/github/installations",
      headers: { authorization: "Bearer made-up-token" },
      payload: { installation_id: 84444444 },
    });

    expect({
      status: res.statusCode,
      membershipChecks: checks.length,
      recorded: await installations.list(),
    }).toEqual({ status: 401, membershipChecks: 0, recorded: [] });
  });
});

function errorField(result: unknown): unknown {
  return result && typeof result === "object"
    ? (result as { error?: unknown }).error
    : undefined;
}

interface GithubStubRoutes {
  entries: StubInstallation[];
  memberships: Record<string, MembershipState>;
  checks: MembershipCheck[];
}

function stubGithubApi(
  entries: StubInstallation[],
  memberships: Record<string, MembershipState>,
): MembershipCheck[] {
  const routes: GithubStubRoutes = { entries, memberships, checks: [] };

  globalThis.fetch = async (input, init) => {
    const raw =
      typeof input === "string" || input instanceof URL
        ? input.toString()
        : input.url;
    const { pathname } = new URL(raw);
    const auth = new Headers(init?.headers).get("authorization") ?? "";

    return routeGithubStub(routes, pathname, auth);
  };

  return routes.checks;
}

function routeGithubStub(
  routes: GithubStubRoutes,
  pathname: string,
  auth: string,
): Response {
  const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
    pathname,
  );

  if (tokenMatch) {
    return installationTokenResponse(routes.entries, Number(tokenMatch[1]));
  }
  const installMatch = /^\/app\/installations\/(\d+)$/.exec(pathname);

  if (installMatch) {
    return installationLookupResponse(routes.entries, Number(installMatch[1]));
  }
  const memberMatch = /^\/orgs\/([^/]+)\/memberships\/([^/]+)$/.exec(pathname);

  if (memberMatch) {
    return membershipLookupResponse(routes.memberships, routes.checks, {
      org: memberMatch[1],
      username: memberMatch[2],
      auth,
    });
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

function installationTokenResponse(
  entries: StubInstallation[],
  id: number,
): Response {
  const found = entries.find((entry) => entry.id === id);

  return found
    ? jsonResponse(
        {
          token: `ghs_inst_${found.id}`,
          expires_at: "2099-01-01T00:00:00Z",
        },
        201,
      )
    : jsonResponse({ message: "Not Found" }, 404);
}

function installationLookupResponse(
  entries: StubInstallation[],
  id: number,
): Response {
  const found = entries.find((entry) => entry.id === id);

  return found
    ? jsonResponse(found, 200)
    : jsonResponse({ message: "Not Found" }, 404);
}

function membershipLookupResponse(
  memberships: Record<string, MembershipState>,
  checks: MembershipCheck[],
  check: MembershipCheck,
): Response {
  checks.push(check);
  const state =
    memberships[`${check.org.toLowerCase()}:${check.username.toLowerCase()}`];

  if (state === "upstream-error") {
    return jsonResponse(
      { message: "Resource not accessible by integration" },
      403,
    );
  }

  if (state === "garbled") {
    return jsonResponse({ unexpected: true }, 200);
  }

  return state
    ? jsonResponse({ state, role: "member" }, 200)
    : jsonResponse({ message: "Not Found" }, 404);
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function installationsAndSessionPool(
  installations: InMemoryGithubInstallations,
  currentNowMs: number,
) {
  const pool = makePool();
  const adaHash = hashToken(ADA_SESSION_TOKEN);

  pool.query.mockImplementation(
    async (rawSql: string, params: unknown[] = []) => {
      const sql = String(rawSql);

      if (sql.includes("UPDATE pipeline.api_tokens SET last_used")) {
        return sessionRows(adaHash, params, currentNowMs);
      }

      if (sql.includes("lore.github_installations")) {
        return handleInstallationQuery(installations, sql, params);
      }

      return { rows: [], rowCount: 0 };
    },
  );

  return pool;
}

function sessionRows(adaHash: string, params: unknown[], currentNowMs: number) {
  if (params[0] !== adaHash) {
    return { rows: [], rowCount: 0 };
  }
  const timestamp = new Date(currentNowMs);

  return {
    rows: [
      {
        id: "session-ada-1",
        scopes: ["admin"],
        kind: "user",
        login: "ada",
        displayName: "Ada",
        avatarUrl: null,
        repos: ["acme-corp/app"],
        github_repo_ids: [],
        github_id: "4242",
        githubRepoId: null,
        membership_checked_at: timestamp,
        reposRefreshedAt: timestamp,
        encryptedTokens: null,
        startedAt: timestamp,
        expiresAt: null,
      },
    ],
    rowCount: 1,
  };
}

async function handleInstallationQuery(
  installations: InMemoryGithubInstallations,
  sql: string,
  params: unknown[],
) {
  const trimmed = sql.trimStart();

  if (trimmed.startsWith("INSERT INTO")) {
    return upsertInstallationRow(installations, params);
  }

  if (trimmed.startsWith("DELETE FROM")) {
    await installations.remove(String(params[0]));

    return { rows: [], rowCount: 1 };
  }

  return selectInstallationRows(installations, sql, params);
}

async function upsertInstallationRow(
  installations: InMemoryGithubInstallations,
  params: unknown[],
) {
  const saved = await installations.upsert({
    installationId: String(params[0]),
    accountLogin: String(params[1]),
    accountType: params[2] as GithubInstallation["accountType"],
    repositorySelection: params[3] as GithubInstallation["repositorySelection"],
    suspendedAt: (params[4] as Date | null) ?? null,
  });

  return {
    rows: [toRow(GITHUB_INSTALLATION_COLUMNS, saved)],
    rowCount: 1,
  };
}

async function selectInstallationRows(
  installations: InMemoryGithubInstallations,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("lower(account_login) = lower($1)")) {
    const found = await installations.findByAccount(String(params[0]));
    const rows = found ? [toRow(GITHUB_INSTALLATION_COLUMNS, found)] : [];

    return { rows, rowCount: rows.length };
  }

  const all = await installations.list();

  return {
    rows: all.map((entry) => toRow(GITHUB_INSTALLATION_COLUMNS, entry)),
    rowCount: all.length,
  };
}
