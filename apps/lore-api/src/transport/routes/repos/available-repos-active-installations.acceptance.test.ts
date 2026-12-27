import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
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
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString();
  process.env.GITHUB_APP_INSTALLATION_ID = "99999999";
});

import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { buildServer } from "../../../app/build-server.js";

const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");
const SUSPENDED_AT = new Date("2026-11-20T10:00:00.000Z");

describe("GET /api/repos/available across active connected installations (FR-552, FR-564)", () => {
  useRateLimitSafeClock();

  afterEach(() => {
    setPool(null as never);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    process.env = { ...ENV_SNAPSHOT };
  });

  it("returns available repositories across active connected installations and omits suspended and uninstalled organizations without calling GitHub for them", async () => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    const installations = await seedMixedInstallations();
    const pool = installationsPool(installations, [
      "re-cinq/already-onboarded",
    ]);

    setPool(pool as never);
    const { attemptedInstallations } = stubAvailableReposFetch();

    const response = await buildServer(() => pool as never).inject({
      method: "GET",
      url: "/api/repos/available",
      headers: AUTH,
    });

    expect({
      status: response.statusCode,
      repos: (response.result as Array<{ full_name: string }>).map(
        (repo) => repo.full_name,
      ),
      attemptedInstallations: attemptedInstallations.toSorted(),
    }).toEqual({
      status: 200,
      repos: [
        "acme-corp/payments-service",
        "acme-corp/public-sdk",
        "re-cinq/lore",
        "re-cinq/lore-pack",
      ],
      attemptedInstallations: ["81111111", "82222222"],
    });
  });

  it("returns an empty available repository list without falling back to GITHUB_APP_INSTALLATION_ID when every recorded installation is suspended", async () => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

    await installations.upsert({
      installationId: "84444444",
      accountLogin: "paused-org",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: SUSPENDED_AT,
    });
    const pool = installationsPool(installations, []);

    setPool(pool as never);
    const { attemptedInstallations } = stubAvailableReposFetch();

    const response = await buildServer(() => pool as never).inject({
      method: "GET",
      url: "/api/repos/available",
      headers: AUTH,
    });

    expect({
      status: response.statusCode,
      repos: response.result,
      attemptedInstallations: attemptedInstallations.toSorted(),
    }).toEqual({
      status: 200,
      repos: [],
      attemptedInstallations: [],
    });
  });

  it("refuses unauthenticated GET /api/repos/available with 401 without querying installations or GitHub", async () => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    const installations = await seedMixedInstallations();
    const pool = installationsPool(installations, []);

    setPool(pool as never);
    const { attemptedInstallations } = stubAvailableReposFetch();

    const response = await buildServer(() => pool as never).inject({
      method: "GET",
      url: "/api/repos/available",
    });

    expect(pool.query).not.toHaveBeenCalled();
    expect({
      status: response.statusCode,
      body: response.result,
      attemptedInstallations: attemptedInstallations.toSorted(),
    }).toEqual({
      status: 401,
      body: { error: "unauthorized" },
      attemptedInstallations: [],
    });
  });

  it("withholds an organization whose installation token request fails with 403 on GitHub while still returning repositories from remaining active installations", async () => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

    await installations.upsert({
      installationId: "85555555",
      accountLogin: "acme-corp",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: null,
    });
    await installations.upsert({
      installationId: "86666666",
      accountLogin: "re-cinq",
      accountType: "Organization",
      repositorySelection: "selected",
      suspendedAt: null,
    });
    const pool = installationsPool(installations, [
      "re-cinq/already-onboarded",
    ]);

    setPool(pool as never);
    const { attemptedInstallations } = stubAvailableReposFetch({
      refusedInstallationId: "85555555",
    });

    const response = await buildServer(() => pool as never).inject({
      method: "GET",
      url: "/api/repos/available",
      headers: AUTH,
    });

    expect({
      status: response.statusCode,
      repos: (response.result as Array<{ full_name: string }>).map(
        (repo) => repo.full_name,
      ),
      attemptedInstallations: attemptedInstallations.toSorted(),
    }).toEqual({
      status: 200,
      repos: ["re-cinq/lore", "re-cinq/lore-pack"],
      attemptedInstallations: ["85555555", "86666666"],
    });
  });

  it("returns 500 instead of an empty available repository list when GitHub answers 401 on the fallback installation", async () => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);
    const pool = installationsPool(installations, []);

    setPool(pool as never);
    const { repositoryListCalls } = stubUnavailableGithubFetch();

    const response = await buildServer(() => pool as never).inject({
      method: "GET",
      url: "/api/repos/available",
      headers: AUTH,
    });

    expect({
      status: response.statusCode,
      body: response.result,
      repositoryListCalls: repositoryListCalls.length,
    }).toEqual({
      status: 500,
      body: { error: "Bad credentials" },
      repositoryListCalls: 0,
    });
  });
});

async function seedMixedInstallations(): Promise<InMemoryGithubInstallations> {
  const store = new InMemoryGithubInstallations(() => INSTALLED_AT);

  await store.upsert({
    installationId: "81111111",
    accountLogin: "acme-corp",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });
  await store.upsert({
    installationId: "82222222",
    accountLogin: "re-cinq",
    accountType: "Organization",
    repositorySelection: "selected",
    suspendedAt: null,
  });
  await store.upsert({
    installationId: "83333333",
    accountLogin: "labs-sandbox",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: SUSPENDED_AT,
  });

  return store;
}

function installationsPool(
  installations: InMemoryGithubInstallations,
  onboardedRepos: string[],
) {
  const pool = makePool();

  pool.query.mockImplementation(async (rawSql: string) => {
    const sql = String(rawSql);

    if (sql.includes("lore.github_installations")) {
      const rows = (await installations.list()).map((row) => ({
        installation_id: row.installationId,
        account_login: row.accountLogin,
        account_type: row.accountType,
        repository_selection: row.repositorySelection,
        suspended_at: row.suspendedAt,
        installed_at: row.installedAt,
        updated_at: row.updatedAt,
      }));

      return { rows, rowCount: rows.length };
    }

    if (sql.includes("lore.repos")) {
      const rows = onboardedRepos.map((full_name) => ({
        full_name,
        team: null,
        settings: {},
        onboarded_at: INSTALLED_AT,
      }));

      return { rows, rowCount: rows.length };
    }

    return { rows: [], rowCount: 0 };
  });

  return pool;
}

function stubAvailableReposFetch(
  options: { refusedInstallationId?: string } = {},
) {
  const attemptedInstallations: string[] = [];
  const reposByToken: Record<
    string,
    Array<{ full_name: string; owner: { login: string }; name: string }>
  > = {
    ghs_inst_81111111: [
      {
        full_name: "acme-corp/payments-service",
        owner: { login: "acme-corp" },
        name: "payments-service",
      },
      {
        full_name: "acme-corp/public-sdk",
        owner: { login: "acme-corp" },
        name: "public-sdk",
      },
    ],
    ghs_inst_82222222: [
      {
        full_name: "re-cinq/already-onboarded",
        owner: { login: "re-cinq" },
        name: "already-onboarded",
      },
      {
        full_name: "re-cinq/lore",
        owner: { login: "re-cinq" },
        name: "lore",
      },
      {
        full_name: "re-cinq/lore-pack",
        owner: { login: "re-cinq" },
        name: "lore-pack",
      },
    ],
    ghs_inst_83333333: [
      {
        full_name: "labs-sandbox/sandbox-app",
        owner: { login: "labs-sandbox" },
        name: "sandbox-app",
      },
    ],
    ghs_inst_84444444: [
      {
        full_name: "paused-org/paused-app",
        owner: { login: "paused-org" },
        name: "paused-app",
      },
    ],
    ghs_inst_86666666: [
      {
        full_name: "re-cinq/already-onboarded",
        owner: { login: "re-cinq" },
        name: "already-onboarded",
      },
      {
        full_name: "re-cinq/lore",
        owner: { login: "re-cinq" },
        name: "lore",
      },
      {
        full_name: "re-cinq/lore-pack",
        owner: { login: "re-cinq" },
        name: "lore-pack",
      },
    ],
    ghs_inst_99999999: [
      {
        full_name: "former-org/uninstalled-app",
        owner: { login: "former-org" },
        name: "uninstalled-app",
      },
    ],
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const { pathname } = new URL(url);
      const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
        pathname,
      );

      if (tokenMatch) {
        attemptedInstallations.push(tokenMatch[1]);

        return mintTokenResponse(tokenMatch[1], options.refusedInstallationId);
      }

      if (pathname === "/installation/repositories") {
        const token = bareBearer(authorizationOf(input, init));

        return jsonResponse(200, {
          repositories: reposByToken[token] ?? [],
        });
      }

      return jsonResponse(404, { message: `Unhandled ${pathname}` });
    }),
  );

  return { attemptedInstallations };
}

function stubUnavailableGithubFetch() {
  const repositoryListCalls: string[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const { pathname } = new URL(
        typeof input === "string" ? input : input.toString(),
      );

      if (pathname === "/installation/repositories") {
        repositoryListCalls.push(pathname);
      }

      return new Response(JSON.stringify({ message: "Bad credentials" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }),
  );

  return { repositoryListCalls };
}

function mintTokenResponse(
  installationId: string,
  refusedInstallationId?: string,
): Response {
  if (installationId === refusedInstallationId) {
    return new Response(
      JSON.stringify({ message: "This installation has been suspended" }),
      {
        status: 403,
        headers: { "content-type": "application/json" },
      },
    );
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

function bareBearer(header: string): string {
  return header.replace(/^(Bearer|token)\s+/i, "");
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
