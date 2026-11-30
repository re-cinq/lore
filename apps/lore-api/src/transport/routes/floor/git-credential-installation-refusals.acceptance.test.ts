import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import {
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");
const SUSPENDED_AT = new Date("2026-11-20T00:00:00.000Z");
const FLOOR_TOKEN = "floor-shared-token";
const FLOOR_URL = "http://floor.test";
const RUN_ID = "run-1";
const VISIT_ID = "visit-1";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();
const ORIGINAL_ENV = { ...process.env };

interface HarnessRunStart {
  startKind: "schedule" | "person";
  actorGithubId: string | null;
}

describe("POST /api/floor/git-credential installation error 409 responses (FR-593)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.FLOOR_GIT_CREDENTIAL_TOKEN = FLOOR_TOKEN;
    process.env.FLOOR_API_URL = FLOOR_URL;
    process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
    process.env.GITHUB_APP_INSTALLATION_ID = "99999999";
    delete process.env.GITHUB_ORGS;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-593" })(
    "answers 409 organization_not_connected without calling GitHub when a multi-org install has no installation for the repository owner, while preserving single-org fallback and connected owners",
    async () => {
      const installations = await seedInstallations();
      const pool = installationsPool(
        installations,
        ["acme-corp/service", "re-cinq/lore"],
        { startKind: "schedule", actorGithubId: null },
      );
      const tracker = stubFetch();
      const server = buildServer(() => pool as never);

      const singleOrgFallback = await requestCredential(
        server,
        "https://github.com/re-cinq/lore",
      );

      process.env.GITHUB_ORGS = "acme-corp,re-cinq";
      const connected = await requestCredential(
        server,
        "https://github.com/acme-corp/service",
      );
      const countBeforeMissing = tracker.githubRequests.length;
      const missing = await requestCredential(
        server,
        "https://github.com/re-cinq/lore",
      );

      expect({
        singleOrgStatus: singleOrgFallback.statusCode,
        singleOrgPassword: bodyOf(singleOrgFallback).password,
        connectedStatus: connected.statusCode,
        connectedPassword: bodyOf(connected).password,
        missingStatus: missing.statusCode,
        missingBody: missing.result,
        githubCallsOnMissing: tracker.githubRequests.slice(countBeforeMissing),
      }).toEqual({
        singleOrgStatus: 200,
        singleOrgPassword: "ghs_inst_99999999",
        connectedStatus: 200,
        connectedPassword: "ghs_inst_81111111",
        missingStatus: 409,
        missingBody: { error: "organization_not_connected" },
        githubCallsOnMissing: [],
      });
    },
  );

  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-593" })(
    "answers 409 installation_suspended without calling GitHub when the repository owner installation is suspended, even with GITHUB_APP_INSTALLATION_ID set",
    async () => {
      const installations = await seedInstallations();

      await installations.upsert({
        installationId: "82222222",
        accountLogin: "re-cinq",
        accountType: "Organization",
        repositorySelection: "all",
        suspendedAt: SUSPENDED_AT,
      });
      const pool = installationsPool(
        installations,
        ["acme-corp/service", "re-cinq/lore"],
        { startKind: "schedule", actorGithubId: null },
      );
      const tracker = stubFetch();
      const server = buildServer(() => pool as never);

      const singleOrgSuspended = await requestCredential(
        server,
        "https://github.com/re-cinq/lore",
      );

      process.env.GITHUB_ORGS = "acme-corp,re-cinq";
      const countBeforeMultiOrgSuspended = tracker.githubRequests.length;
      const multiOrgSuspended = await requestCredential(
        server,
        "https://github.com/re-cinq/lore",
      );
      const active = await requestCredential(
        server,
        "https://github.com/acme-corp/service",
      );

      expect({
        singleOrgStatus: singleOrgSuspended.statusCode,
        singleOrgBody: singleOrgSuspended.result,
        multiOrgStatus: multiOrgSuspended.statusCode,
        multiOrgBody: multiOrgSuspended.result,
        activeStatus: active.statusCode,
        githubCallsOnSuspended: tracker.githubRequests.slice(
          0,
          countBeforeMultiOrgSuspended,
        ),
        mintedInstallations: tracker.mintedInstallations,
      }).toEqual({
        singleOrgStatus: 409,
        singleOrgBody: { error: "installation_suspended" },
        multiOrgStatus: 409,
        multiOrgBody: { error: "installation_suspended" },
        activeStatus: 200,
        githubCallsOnSuspended: [],
        mintedInstallations: ["81111111"],
      });
    },
  );

  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-593" })(
    "answers 409 organization_not_connected and installation_suspended during starterGate for a person-started run without cancelling the run or calling GitHub",
    async () => {
      process.env.GITHUB_ORGS = "acme-corp,re-cinq,paused-org";
      const installations = await seedInstallations();

      await installations.upsert({
        installationId: "83333333",
        accountLogin: "paused-org",
        accountType: "Organization",
        repositorySelection: "all",
        suspendedAt: SUSPENDED_AT,
      });
      const pool = installationsPool(
        installations,
        ["re-cinq/lore", "paused-org/app"],
        { startKind: "person", actorGithubId: "123" },
      );
      const tracker = stubFetch();
      const server = buildServer(() => pool as never);

      const missing = await requestCredential(
        server,
        "https://github.com/re-cinq/lore",
      );
      const suspended = await requestCredential(
        server,
        "https://github.com/paused-org/app",
      );

      expect({
        missingStatus: missing.statusCode,
        missingBody: missing.result,
        suspendedStatus: suspended.statusCode,
        suspendedBody: suspended.result,
        githubRequests: tracker.githubRequests,
        cancelledRuns: tracker.cancelledRuns,
      }).toEqual({
        missingStatus: 409,
        missingBody: { error: "organization_not_connected" },
        suspendedStatus: 409,
        suspendedBody: { error: "installation_suspended" },
        githubRequests: [],
        cancelledRuns: [],
      });
    },
  );

  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-593" })(
    "answers 401 bad-token, not 409, to a made-up bearer asking for a repository whose owner is suspended or not connected, and asks GitHub nothing",
    async () => {
      process.env.GITHUB_ORGS = "acme-corp,re-cinq,paused-org";
      const installations = await seedInstallations();

      await installations.upsert({
        installationId: "83333333",
        accountLogin: "paused-org",
        accountType: "Organization",
        repositorySelection: "all",
        suspendedAt: SUSPENDED_AT,
      });
      const pool = installationsPool(
        installations,
        ["re-cinq/lore", "paused-org/app"],
        { startKind: "schedule", actorGithubId: null },
      );
      const tracker = stubFetch();
      const server = buildServer(() => pool as never);

      const missing = await requestCredential(
        server,
        "https://github.com/re-cinq/lore",
        "made-up-token",
      );
      const suspended = await requestCredential(
        server,
        "https://github.com/paused-org/app",
        "made-up-token",
      );

      expect({
        missingStatus: missing.statusCode,
        missingBody: missing.result,
        suspendedStatus: suspended.statusCode,
        suspendedBody: suspended.result,
        githubRequests: tracker.githubRequests,
      }).toEqual({
        missingStatus: 401,
        missingBody: { error: "bad-token" },
        suspendedStatus: 401,
        suspendedBody: { error: "bad-token" },
        githubRequests: [],
      });
    },
  );

  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-593" })(
    "answers 403 repo-not-onboarded, not 409, for a repository outside lore.repos whose owner is suspended or not connected, so the answer says nothing of another organization's installation",
    async () => {
      process.env.GITHUB_ORGS = "acme-corp,re-cinq,paused-org";
      const installations = await seedInstallations();

      await installations.upsert({
        installationId: "83333333",
        accountLogin: "paused-org",
        accountType: "Organization",
        repositorySelection: "all",
        suspendedAt: SUSPENDED_AT,
      });
      const pool = installationsPool(installations, ["acme-corp/service"], {
        startKind: "schedule",
        actorGithubId: null,
      });
      const tracker = stubFetch();
      const server = buildServer(() => pool as never);

      const missing = await requestCredential(
        server,
        "https://github.com/re-cinq/lore",
      );
      const suspended = await requestCredential(
        server,
        "https://github.com/paused-org/app",
      );

      expect({
        missingStatus: missing.statusCode,
        missingBody: missing.result,
        suspendedStatus: suspended.statusCode,
        suspendedBody: suspended.result,
        githubRequests: tracker.githubRequests,
      }).toEqual({
        missingStatus: 403,
        missingBody: { error: "repo-not-onboarded" },
        suspendedStatus: 403,
        suspendedBody: { error: "repo-not-onboarded" },
        githubRequests: [],
      });
    },
  );

  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-593" })(
    "refuses with 500 and mints nothing when reading lore.github_installations fails, never falling back to GITHUB_APP_INSTALLATION_ID",
    async () => {
      process.env.GITHUB_ORGS = "acme-corp,re-cinq";
      const installations = await seedInstallations();
      const pool = installationsPool(installations, ["acme-corp/service"], {
        startKind: "schedule",
        actorGithubId: null,
      });
      const answer = pool.query.getMockImplementation()!;

      pool.query.mockImplementation(
        async (rawSql: string, params: unknown[] = []) => {
          enforceTrue(
            !String(rawSql).includes("lore.github_installations"),
            Error,
            "connection terminated unexpectedly",
          );

          return answer(rawSql, params);
        },
      );
      const tracker = stubFetch();
      const server = buildServer(() => pool as never);

      const res = await requestCredential(
        server,
        "https://github.com/acme-corp/service",
      );

      expect({
        status: res.statusCode,
        password: bodyOf(res).password,
        mintedInstallations: tracker.mintedInstallations,
      }).toEqual({
        status: 500,
        password: undefined,
        mintedInstallations: [],
      });
    },
  );
});

async function requestCredential(
  server: ReturnType<typeof buildServer>,
  repoUrl: string,
  bearer: string = FLOOR_TOKEN,
) {
  return server.inject({
    method: "POST",
    url: "/api/floor/git-credential",
    headers: { authorization: `Bearer ${bearer}` },
    payload: { repoUrl, access: "write", runId: RUN_ID, visitId: VISIT_ID },
  });
}

function bodyOf(res: { result?: unknown }): {
  password?: string;
  error?: string;
} {
  return (res.result ?? {}) as { password?: string; error?: string };
}

async function seedInstallations(): Promise<InMemoryGithubInstallations> {
  const store = new InMemoryGithubInstallations(() => INSTALLED_AT);

  await store.upsert({
    installationId: "81111111",
    accountLogin: "acme-corp",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });

  return store;
}

function installationsPool(
  installations: InMemoryGithubInstallations,
  onboardedRepos: string[],
  runStart: HarnessRunStart,
) {
  const pool = makePool();

  pool.query.mockImplementation(
    async (rawSql: string, params: unknown[] = []) => {
      const sql = String(rawSql);

      if (sql.includes("lore.github_installations")) {
        return queryInstallations(installations, sql, params);
      }

      if (sql.includes("lore.run_starts")) {
        return {
          rows: [
            {
              start_kind: runStart.startKind,
              actor_github_id: runStart.actorGithubId,
              github_repo_id: "1",
            },
          ],
          rowCount: 1,
        };
      }

      if (sql.includes("lore.repos")) {
        return queryRepos(onboardedRepos, params);
      }

      return { rows: [], rowCount: 0 };
    },
  );

  return pool;
}

function queryRepos(onboardedRepos: string[], params: unknown[]) {
  const requested = String(params[0] ?? "").toLowerCase();
  const found = onboardedRepos.some((repo) => repo.toLowerCase() === requested);

  return {
    rows: found ? [{ found: 1, github_id: null, settings: {} }] : [],
    rowCount: found ? 1 : 0,
  };
}

async function queryInstallations(
  installations: InMemoryGithubInstallations,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("lower(account_login) = lower($1)")) {
    const found = await installations.findByAccount(String(params[0]));
    const rows = found ? [toRow(found)] : [];

    return { rows, rowCount: rows.length };
  }

  const rows = (await installations.list()).map(toRow);

  return { rows, rowCount: rows.length };
}

function toRow(row: {
  installationId: string;
  accountLogin: string;
  accountType: string;
  repositorySelection: string;
  suspendedAt: Date | null;
  installedAt: Date;
  updatedAt: Date;
}) {
  return {
    installation_id: row.installationId,
    account_login: row.accountLogin,
    account_type: row.accountType,
    repository_selection: row.repositorySelection,
    suspended_at: row.suspendedAt,
    installed_at: row.installedAt,
    updated_at: row.updatedAt,
  };
}

function stubFetch() {
  const githubRequests: string[] = [];
  const mintedInstallations: string[] = [];
  const cancelledRuns: string[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const { pathname, origin } = new URL(url);

      if (origin === FLOOR_URL) {
        return floorResponse(pathname, init?.method ?? "GET", cancelledRuns);
      }
      githubRequests.push(pathname);

      return githubResponse(pathname, mintedInstallations);
    }),
  );

  return { githubRequests, mintedInstallations, cancelledRuns };
}

function githubResponse(pathname: string, mintedInstallations: string[]) {
  const match = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(pathname);

  if (match) {
    mintedInstallations.push(match[1]);

    return jsonResponse(
      {
        token: `ghs_inst_${match[1]}`,
        expires_at: "2099-01-01T00:00:00Z",
      },
      201,
    );
  }

  return jsonResponse({ message: `Unhandled ${pathname}` }, 404);
}

function floorResponse(
  pathname: string,
  method: string,
  cancelledRuns: string[],
): Response {
  const cancelMatch = /^\/assembly-runs\/([^/]+)\/cancel$/.exec(pathname);

  if (method === "POST" && cancelMatch) {
    cancelledRuns.push(cancelMatch[1]);

    return jsonResponse({ id: cancelMatch[1] });
  }

  if (pathname === `/assembly-runs/${RUN_ID}`) {
    return jsonResponse({
      run: {
        id: RUN_ID,
        lineId: "code-review",
        lineHash: "h1",
        repo: "github.com/acme-corp/service",
        subjectKey: null,
        startItems: {},
        outcome: null,
        reason: null,
        createdAt: "2026-11-25T10:00:00.000Z",
        finishedAt: null,
      },
      bag: {},
    });
  }

  if (pathname === `/station-runs/${VISIT_ID}`) {
    return jsonResponse({
      id: VISIT_ID,
      runId: RUN_ID,
      nodeId: "review",
      iteration: 1,
      stationHash: null,
      agentDefinitionHash: null,
      brief: { needs: {}, writes: [], prompt: "" },
      report: null,
      worker: null,
      requestedBy: null,
      branch: null,
      deadline: null,
      openedAt: "2026-11-25T10:00:00.000Z",
      finishedAt: null,
      resumedFrom: null,
      agentSettings: null,
      cost: null,
    });
  }

  return jsonResponse({ title: "Not Found", status: 404 }, 404);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
