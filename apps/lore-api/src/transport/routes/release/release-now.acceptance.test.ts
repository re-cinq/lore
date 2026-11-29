import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import { useMirrorOwner } from "@re-cinq/lore-shared/floor/floor-client.js";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const ENV_SNAPSHOT = vi.hoisted(() => ({ ...process.env }));

vi.hoisted(async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

  process.env.LORE_INGEST_TOKEN = "test-ingest-token";
  process.env.FLOOR_API_URL = "http://floor.test";
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString();
  process.env.GITHUB_APP_INSTALLATION_ID = "99999999";
});

import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { buildServer } from "../../../app/build-server.js";

const FLOOR_URL = "http://floor.test";
const HEAD_SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");

describe("POST /api/repos/{owner}/{repo}/release multi-organization installation routing", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.FLOOR_API_URL = FLOOR_URL;
    process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
    process.env.GITHUB_APP_INSTALLATION_ID = "99999999";
    useMirrorOwner(async () => null);
  });

  afterEach(() => {
    useMirrorOwner(null);
    setPool(null as never);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    process.env = { ...ENV_SNAPSHOT };
  });

  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-554" })(
    "resolves each repository owner's recorded installation in lore.github_installations when starting an on-demand release",
    async () => {
      const installations = await seedInstallations();
      const pool = releasePool(installations);

      setPool(pool as never);
      const { mintedInstallations, githubAuthHeaders, floorReleaseKeys } =
        stubReleaseFetch();
      const server = buildServer(() => pool as never);

      const secondary = await server.inject({
        method: "POST",
        url: "/api/repos/secondary-org/app/release",
        headers: AUTH,
      });
      const primary = await server.inject({
        method: "POST",
        url: "/api/repos/primary-org/app/release",
        headers: AUTH,
      });

      expect({
        statuses: [secondary.statusCode, primary.statusCode],
        mintedInstallations,
        githubAuthHeaders,
        floorReleaseKeys,
      }).toEqual({
        statuses: [202, 202],
        mintedInstallations: ["81111111", "99999999"],
        githubAuthHeaders: {
          "secondary-org/app:repo": "token ghs_inst_81111111",
          "secondary-org/app:ref": "token ghs_inst_81111111",
          "primary-org/app:repo": "token ghs_inst_99999999",
          "primary-org/app:ref": "token ghs_inst_99999999",
        },
        floorReleaseKeys: [
          `secondary-org/app:${HEAD_SHA}`,
          `primary-org/app:${HEAD_SHA}`,
        ],
      });
    },
  );

  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-561" })(
    "refuses rather than falling back to GITHUB_APP_INSTALLATION_ID when the owner's recorded installation cannot mint a token",
    async () => {
      const installations = await seedInstallations();

      await installations.upsert({
        installationId: "83333333",
        accountLogin: "broken-org",
        accountType: "Organization",
        repositorySelection: "all",
        suspendedAt: null,
      });
      const pool = releasePool(installations);

      setPool(pool as never);
      const { mintedInstallations, githubAuthHeaders, floorReleaseKeys } =
        stubReleaseFetch();
      const server = buildServer(() => pool as never);

      const response = await server.inject({
        method: "POST",
        url: "/api/repos/broken-org/app/release",
        headers: AUTH,
      });

      expect({
        status: response.statusCode,
        mintedInstallations,
        fellBackToEnv: mintedInstallations.includes("99999999"),
        githubAuthHeaders,
        floorReleaseKeys,
      }).toEqual({
        status: 500,
        mintedInstallations: ["83333333"],
        fellBackToEnv: false,
        githubAuthHeaders: {},
        floorReleaseKeys: [],
      });
    },
  );

  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-561" })(
    "refuses rather than falling back to GITHUB_APP_INSTALLATION_ID when reading lore.github_installations errors",
    async () => {
      const installations = await seedInstallations();
      const pool = releasePool(installations, {
        installationsError: new Error("connection terminated"),
      });

      setPool(pool as never);
      const { mintedInstallations, githubAuthHeaders, floorReleaseKeys } =
        stubReleaseFetch();
      const server = buildServer(() => pool as never);

      const response = await server.inject({
        method: "POST",
        url: "/api/repos/secondary-org/app/release",
        headers: AUTH,
      });

      expect({
        status: response.statusCode,
        mintedInstallations,
        githubAuthHeaders,
        floorReleaseKeys,
      }).toEqual({
        status: 500,
        mintedInstallations: [],
        githubAuthHeaders: {},
        floorReleaseKeys: [],
      });
    },
  );

  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-554" })(
    "refuses a caller with no credential or a made-up one with 401, minting no installation token and starting no release",
    async () => {
      const installations = await seedInstallations();
      const pool = releasePool(installations);

      setPool(pool as never);
      const { mintedInstallations, githubAuthHeaders, floorReleaseKeys } =
        stubReleaseFetch();
      const server = buildServer(() => pool as never);

      const anonymous = await server.inject({
        method: "POST",
        url: "/api/repos/secondary-org/app/release",
      });
      const madeUp = await server.inject({
        method: "POST",
        url: "/api/repos/secondary-org/app/release",
        headers: { authorization: "Bearer made-up-token" },
      });

      expect({
        statuses: [anonymous.statusCode, madeUp.statusCode],
        mintedInstallations,
        githubAuthHeaders,
        floorReleaseKeys,
      }).toEqual({
        statuses: [401, 401],
        mintedInstallations: [],
        githubAuthHeaders: {},
        floorReleaseKeys: [],
      });
    },
  );
});

async function seedInstallations(): Promise<InMemoryGithubInstallations> {
  const store = new InMemoryGithubInstallations(() => INSTALLED_AT);

  await store.upsert({
    installationId: "99999999",
    accountLogin: "primary-org",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });
  await store.upsert({
    installationId: "81111111",
    accountLogin: "secondary-org",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });

  return store;
}

function releasePool(
  installations: InMemoryGithubInstallations,
  { installationsError }: { installationsError?: Error } = {},
) {
  const pool = makePool();
  const runQuery = async (rawSql: unknown, params: unknown[] = []) => {
    const sql = String(rawSql);

    if (sql.includes("lore.github_installations") && installationsError) {
      throw installationsError;
    }

    if (sql.includes("lore.github_installations")) {
      return queryInstallations(installations, sql, params);
    }

    const rows = fixedRowsFor(sql, params);

    return { rows, rowCount: rows.length };
  };

  pool.query.mockImplementation(runQuery);
  pool.__client.query.mockImplementation(runQuery);

  return pool;
}

function fixedRowsFor(sql: string, params: unknown[]): unknown[] {
  if (sql.includes("SELECT r.github_id")) {
    return [{ github_id: "1001", id_count: 1 }];
  }

  if (sql.includes("SELECT 1 AS onboarded")) {
    return [{ onboarded: 1 }];
  }

  if (sql.includes("SELECT github_id FROM lore.repos")) {
    return [{ github_id: "1001" }];
  }

  if (sql.includes("FROM lore.repos WHERE LOWER(full_name) = LOWER($1)")) {
    return [repoRecordRow(params[0])];
  }

  return [];
}

function repoRecordRow(rawFullName: unknown) {
  const fullName = String(rawFullName ?? "");
  const [owner = "", name = ""] = fullName.split("/");

  return {
    id: "repo-1",
    owner,
    name,
    full_name: fullName,
    team: null,
    onboarded_at: INSTALLED_AT,
    last_ingested_at: null,
    onboarding_pr_url: null,
    onboarding_pr_merged: true,
    settings: {},
    outcome_stats: null,
  };
}

async function queryInstallations(
  installations: InMemoryGithubInstallations,
  sql: string,
  params: unknown[],
) {
  if (!sql.includes("lower(account_login) = lower($1)")) {
    const rows = (await installations.list()).map(toInstallationRow);

    return { rows, rowCount: rows.length };
  }

  const found = await installations.findByAccount(String(params[0]));
  const rows = found ? [toInstallationRow(found)] : [];

  return { rows, rowCount: rows.length };
}

function toInstallationRow(row: {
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

interface ReleaseFetchState {
  mintedInstallations: string[];
  githubAuthHeaders: Record<string, string>;
  floorReleaseKeys: string[];
}

function stubReleaseFetch() {
  const state: ReleaseFetchState = {
    mintedInstallations: [],
    githubAuthHeaders: {},
    floorReleaseKeys: [],
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const target = new URL(urlOf(input));

      if (target.origin === FLOOR_URL) {
        return handleFloorRequest(
          target.pathname,
          await bodyTextOf(input, init),
          state.floorReleaseKeys,
        );
      }

      return handleGitHubRequest(
        decodeURIComponent(target.pathname),
        authorizationOf(input, init),
        state,
      );
    }),
  );

  return state;
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input;
  }

  return input instanceof Request ? input.url : input.toString();
}

async function bodyTextOf(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Promise<string> {
  if (typeof init?.body === "string") {
    return init.body;
  }

  return input instanceof Request ? input.clone().text() : "{}";
}

interface FloorStartBody {
  repo?: string;
  startItems?: { release_key?: { ref?: string } };
}

function handleFloorRequest(
  pathname: string,
  rawBody: string,
  floorReleaseKeys: string[],
): Response {
  if (pathname !== "/assembly-lines/release/start") {
    return jsonResponse(404, { title: "Not Found", status: 404 });
  }

  const parsed = JSON.parse(rawBody) as FloorStartBody;

  floorReleaseKeys.push(releaseKeyRef(parsed));

  return jsonResponse(
    201,
    startedReleasePayload(parsed, floorReleaseKeys.length),
  );
}

function releaseKeyRef(parsed: FloorStartBody): string {
  return parsed.startItems?.release_key?.ref ?? "";
}

function startedReleasePayload(parsed: FloorStartBody, runNumber: number) {
  return {
    run: {
      id: `run-release-${runNumber}`,
      lineId: "release",
      lineHash: "h1",
      repo: parsed.repo ?? "github.com/secondary-org/app",
      subjectKey: null,
      startItems: parsed.startItems ?? {},
      outcome: null,
      reason: null,
      createdAt: "2026-11-29T10:00:00.000Z",
      finishedAt: null,
    },
    joined: false,
  };
}

function handleGitHubRequest(
  pathname: string,
  authHeader: string,
  state: ReleaseFetchState,
): Response {
  const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
    pathname,
  );

  if (tokenMatch) {
    state.mintedInstallations.push(tokenMatch[1]);

    return mintTokenResponse(tokenMatch[1]);
  }

  const repoMatch = /^\/repos\/([^/]+\/[^/]+)$/.exec(pathname);

  if (repoMatch) {
    state.githubAuthHeaders[`${repoMatch[1]}:repo`] = authHeader;

    return jsonResponse(200, { default_branch: "main" });
  }

  const refMatch = /^\/repos\/([^/]+\/[^/]+)\/git\/ref\/heads\/main$/.exec(
    pathname,
  );

  if (refMatch) {
    state.githubAuthHeaders[`${refMatch[1]}:ref`] = authHeader;

    return jsonResponse(200, { object: { sha: HEAD_SHA } });
  }

  return jsonResponse(404, { message: `Unhandled ${pathname}` });
}

function mintTokenResponse(installationId: string): Response {
  if (installationId === "83333333") {
    return jsonResponse(401, { message: "Suspended" });
  }

  return jsonResponse(201, {
    token: `ghs_inst_${installationId}`,
    expires_at: "2099-01-01T00:00:00Z",
  });
}

function authorizationOf(
  input: string | URL | Request,
  init?: RequestInit,
): string {
  const headers =
    init?.headers ?? (input instanceof Request ? input.headers : undefined);

  return headers ? (new Headers(headers).get("authorization") ?? "") : "";
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
