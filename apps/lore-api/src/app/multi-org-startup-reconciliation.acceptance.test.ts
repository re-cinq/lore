import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GITHUB_INSTALLATION_COLUMNS,
  type GithubInstallation,
} from "@re-cinq/lore-shared/models/github-installation.js";
import { toRow } from "@re-cinq/lore-shared/lib/row.js";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "./build-server.js";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const CLOCK_INSTANT = new Date("2026-11-20T10:00:00.000Z");

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();

const FULL_PERMISSIONS: Record<string, string> = {
  actions: "write",
  actions_variables: "write",
  checks: "write",
  contents: "write",
  issues: "write",
  members: "read",
  metadata: "read",
  pull_requests: "write",
  repository_hooks: "write",
  secrets: "write",
  workflows: "write",
};

interface GithubInstallationStub {
  id: number;
  account: { login: string; type: string };
  repository_selection: string;
  suspended_at: string | null;
  permissions: Record<string, string>;
}

describe("Multi-organization startup reconciliation (FR-569, FR-573, FR-574, FR-583)", () => {
  beforeEach(() => {
    delete process.env.LORE_DB_HOST;
    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("seeds allowlisted installations and updates suspended_at and removed installations from GET /app/installations at startup without GITHUB_APP_INSTALLATION_ID", async () => {
    delete process.env.GITHUB_APP_INSTALLATION_ID;
    process.env.GITHUB_ORG = "acme-corp";
    process.env.GITHUB_ORGS = "acme-corp, re-cinq, beta-org";

    const installations = new InMemoryGithubInstallations(() => CLOCK_INSTANT);

    await installations.upsert({
      installationId: "81111111",
      accountLogin: "acme-corp",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: null,
    });
    await installations.upsert({
      installationId: "82222222",
      accountLogin: "re-cinq",
      accountType: "Organization",
      repositorySelection: "selected",
      suspendedAt: new Date("2026-11-18T00:00:00.000Z"),
    });
    await installations.upsert({
      installationId: "83333333",
      accountLogin: "stale-org",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: null,
    });

    const pool = installationsPool(installations);
    const observed = stubAppListProbes([
      {
        id: 81111111,
        account: { login: "acme-corp", type: "Organization" },
        repository_selection: "all",
        suspended_at: "2026-11-20T12:00:00.000Z",
        permissions: FULL_PERMISSIONS,
      },
      {
        id: 82222222,
        account: { login: "Re-Cinq", type: "Organization" },
        repository_selection: "selected",
        suspended_at: null,
        permissions: FULL_PERMISSIONS,
      },
      {
        id: 84444444,
        account: { login: "Beta-Org", type: "Organization" },
        repository_selection: "all",
        suspended_at: null,
        permissions: FULL_PERMISSIONS,
      },
      {
        id: 89999999,
        account: { login: "outsider-org", type: "Organization" },
        repository_selection: "all",
        suspended_at: null,
        permissions: FULL_PERMISSIONS,
      },
    ]);

    const server = buildServer(() => pool as never);

    try {
      await server.start();
      await vi.waitFor(
        async () => {
          expect(observed.listCalls).toBeGreaterThanOrEqual(1);
          const rows = await installations.list();

          expect(
            rows.map((row) => ({
              installationId: row.installationId,
              accountLogin: row.accountLogin,
              suspendedAt: row.suspendedAt?.toISOString() ?? null,
            })),
          ).toEqual([
            {
              installationId: "81111111",
              accountLogin: "acme-corp",
              suspendedAt: "2026-11-20T12:00:00.000Z",
            },
            {
              installationId: "84444444",
              accountLogin: "Beta-Org",
              suspendedAt: null,
            },
            {
              installationId: "82222222",
              accountLogin: "Re-Cinq",
              suspendedAt: null,
            },
          ]);
        },
        { timeout: 500 },
      );
    } finally {
      await server.stop();
    }
  });

  it("warns at startup when no allowlisted organization has an active installation", async () => {
    delete process.env.GITHUB_APP_INSTALLATION_ID;
    process.env.GITHUB_ORG = "acme-corp";
    process.env.GITHUB_ORGS = "acme-corp, re-cinq";

    const installations = new InMemoryGithubInstallations(() => CLOCK_INSTANT);
    const pool = installationsPool(installations);
    const observed = stubAppListProbes([
      {
        id: 81111111,
        account: { login: "acme-corp", type: "Organization" },
        repository_selection: "all",
        suspended_at: "2026-11-20T12:00:00.000Z",
        permissions: FULL_PERMISSIONS,
      },
      {
        id: 89999999,
        account: { login: "outsider-org", type: "Organization" },
        repository_selection: "all",
        suspended_at: null,
        permissions: FULL_PERMISSIONS,
      },
    ]);
    const warnings = captureWarnings();
    const server = buildServer(() => pool as never);

    try {
      await server.start();
      await vi.waitFor(
        () => {
          expect(observed.listCalls).toBeGreaterThanOrEqual(1);
          expect(
            warnings
              .lines()
              .some((line) =>
                /active|allowlist|installation|startup check failed/i.test(
                  line,
                ),
              ),
          ).toBe(true);
        },
        { timeout: 500 },
      );
    } finally {
      await server.stop();
    }
  });

  it("leaves every recorded installation alone and warns, naming GITHUB_ORGS and GITHUB_ORG, when neither variable is set", async () => {
    await expectRegistryLeftAlone(undefined);
  });

  it("leaves every recorded installation alone and warns when GITHUB_ORGS holds only commas and spaces and GITHUB_ORG is unset", async () => {
    await expectRegistryLeftAlone(" , ,");
  });

  it("reconciles the single GITHUB_ORG installation at startup when GITHUB_ORGS is unset and GITHUB_APP_INSTALLATION_ID is set", async () => {
    delete process.env.GITHUB_ORGS;
    process.env.GITHUB_ORG = "acme-corp";
    process.env.GITHUB_APP_INSTALLATION_ID = "81111111";

    const installations = new InMemoryGithubInstallations(() => CLOCK_INSTANT);
    const pool = installationsPool(installations);

    stubAppListProbes([
      {
        id: 81111111,
        account: { login: "acme-corp", type: "Organization" },
        repository_selection: "all",
        suspended_at: null,
        permissions: FULL_PERMISSIONS,
      },
    ]);

    const server = buildServer(() => pool as never);

    try {
      await server.start();
      await vi.waitFor(
        async () => {
          const rows = await installations.list();

          expect(
            rows.map((row) => ({
              installationId: row.installationId,
              accountLogin: row.accountLogin,
              suspendedAt: row.suspendedAt,
            })),
          ).toEqual([
            {
              installationId: "81111111",
              accountLogin: "acme-corp",
              suspendedAt: null,
            },
          ]);
        },
        { timeout: 500 },
      );
    } finally {
      await server.stop();
    }
  });
});

async function expectRegistryLeftAlone(orgs: string | undefined) {
  delete process.env.GITHUB_APP_INSTALLATION_ID;
  delete process.env.GITHUB_ORG;
  delete process.env.GITHUB_ORGS;
  Object.assign(process.env, orgs === undefined ? {} : { GITHUB_ORGS: orgs });

  const installations = new InMemoryGithubInstallations(() => CLOCK_INSTANT);

  await installations.upsert({
    installationId: "81111111",
    accountLogin: "acme-corp",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });
  await installations.upsert({
    installationId: "83333333",
    accountLogin: "stale-org",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });

  const pool = installationsPool(installations);
  const observed = stubAppListProbes([
    {
      id: 84444444,
      account: { login: "beta-org", type: "Organization" },
      repository_selection: "all",
      suspended_at: null,
      permissions: FULL_PERMISSIONS,
    },
  ]);
  const warnings = captureWarnings();
  const server = buildServer(() => pool as never);

  try {
    await server.start();
    await vi.waitFor(
      () => {
        expect(
          warnings
            .lines()
            .filter(
              (line) =>
                /GITHUB_ORGS\b.*GITHUB_ORG\b/.test(line) &&
                line.includes("left alone"),
            ),
        ).toHaveLength(1);
      },
      { timeout: 500 },
    );

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect({
      recorded: (await installations.list()).map((row) => row.installationId),
      listCalls: observed.listCalls,
    }).toEqual({ recorded: ["81111111", "83333333"], listCalls: 0 });
  } finally {
    await server.stop();
  }
}

function captureWarnings(): { lines: () => string[] } {
  const captured: string[] = [];

  vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    captured.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    captured.push(args.map(String).join(" "));
  });

  return { lines: () => captured };
}

function stubAppListProbes(entries: GithubInstallationStub[]): {
  listCalls: number;
} {
  const observed = { listCalls: 0 };

  globalThis.fetch = async (input) => {
    const raw =
      typeof input === "string" || input instanceof URL
        ? input.toString()
        : input.url;
    const { pathname } = new URL(raw);

    return routeAppProbe(pathname, entries, observed);
  };

  return observed;
}

function routeAppProbe(
  pathname: string,
  entries: GithubInstallationStub[],
  observed: { listCalls: number },
): Response {
  if (pathname === "/app/installations") {
    observed.listCalls += 1;

    return jsonResponse(entries, 200);
  }

  if (pathname === "/app/hook/config") {
    return jsonResponse(
      {
        content_type: "json",
        url: "https://lore-api.example/api/webhook/github-app",
      },
      200,
    );
  }

  const singleMatch = /^\/app\/installations\/(\d+)$/.exec(pathname);

  if (singleMatch) {
    const found = entries.find((entry) => entry.id === Number(singleMatch[1]));

    return found
      ? jsonResponse(found, 200)
      : jsonResponse({ message: "Not Found" }, 404);
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function installationsPool(installations: InMemoryGithubInstallations) {
  const pool = makePool();

  pool.query.mockImplementation(
    async (rawSql: string, params: unknown[] = []) => {
      const sql = String(rawSql);

      if (sql.includes("lore.github_installations")) {
        return handleInstallationQuery(installations, sql, params);
      }

      return { rows: [], rowCount: 0 };
    },
  );

  return pool;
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

describe("Startup reconciliation refuses to act on a GET /app/installations answer it cannot trust (FR-569, FR-574)", () => {
  beforeEach(() => {
    delete process.env.LORE_DB_HOST;
    delete process.env.GITHUB_APP_INSTALLATION_ID;
    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
    process.env.GITHUB_ORG = "acme-corp";
    process.env.GITHUB_ORGS = "acme-corp, re-cinq";
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("keeps every recorded installation when GET /app/installations answers 500 at startup", async () => {
    const installations = await seededInstallations();
    const ids = await startAndSettle(installations, () =>
      jsonResponse({ message: "Server Error" }, 500),
    );

    expect(ids).toEqual(["81111111", "82222222"]);
  });

  it("keeps every recorded installation when GET /app/installations answers 200 with a body that is not a list of installations", async () => {
    const installations = await seededInstallations();
    const ids = await startAndSettle(installations, () =>
      jsonResponse({ message: "API rate limit exceeded" }, 200),
    );

    expect(ids).toEqual(["81111111", "82222222"]);
  });

  it("keeps an allowlisted installation GitHub lists on the second page of GET /app/installations", async () => {
    const installations = await seededInstallations();
    const ids = await startAndSettle(installations, (url) => {
      if (url.searchParams.get("page") === "2") {
        return jsonResponse([listedEntry(82222222, "re-cinq")], 200);
      }
      const next = new URL(url);

      next.searchParams.set("page", "2");

      return new Response(
        JSON.stringify([listedEntry(81111111, "acme-corp")]),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            link: `<${next.toString()}>; rel="next", <${next.toString()}>; rel="last"`,
          },
        },
      );
    });

    expect(ids).toEqual(["81111111", "82222222"]);
  });

  it("keeps every recorded installation when the second page of GET /app/installations answers 500 at startup", async () => {
    const installations = await seededInstallations();
    const ids = await startAndSettle(installations, (url) => {
      if (url.searchParams.get("page") === "2") {
        return jsonResponse({ message: "Server Error" }, 500);
      }

      return pagedResponse(url, [listedEntry(81111111, "acme-corp")]);
    });

    expect(ids).toEqual(["81111111", "82222222"]);
  });

  it("keeps every recorded installation when GET /app/installations keeps pointing to a next page without end", async () => {
    const installations = await seededInstallations();
    const ids = await startAndSettle(installations, (url) =>
      pagedResponse(url, [listedEntry(81111111, "acme-corp")]),
    );

    expect(ids).toEqual(["81111111", "82222222"]);
  });
});

function pagedResponse(url: URL, entries: GithubInstallationStub[]): Response {
  const next = new URL(url);

  next.searchParams.set(
    "page",
    String(Number(url.searchParams.get("page") ?? "1") + 1),
  );

  return new Response(JSON.stringify(entries), {
    status: 200,
    headers: {
      "content-type": "application/json",
      link: `<${next.toString()}>; rel="next"`,
    },
  });
}

function listedEntry(id: number, login: string): GithubInstallationStub {
  return {
    id,
    account: { login, type: "Organization" },
    repository_selection: "all",
    suspended_at: null,
    permissions: FULL_PERMISSIONS,
  };
}

async function seededInstallations(): Promise<InMemoryGithubInstallations> {
  const installations = new InMemoryGithubInstallations(() => CLOCK_INSTANT);

  await installations.upsert({
    installationId: "81111111",
    accountLogin: "acme-corp",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });
  await installations.upsert({
    installationId: "82222222",
    accountLogin: "re-cinq",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });

  return installations;
}

async function startAndSettle(
  installations: InMemoryGithubInstallations,
  listAnswer: (url: URL) => Response,
): Promise<string[]> {
  const observed = { listCalls: 0 };

  globalThis.fetch = async (input) => {
    const raw =
      typeof input === "string" || input instanceof URL
        ? input.toString()
        : input.url;
    const url = new URL(raw);

    if (url.pathname === "/app/installations") {
      observed.listCalls += 1;

      return listAnswer(url);
    }

    return routeAppProbe(url.pathname, [], observed);
  };

  const warnings = captureWarnings();
  const pool = installationsPool(installations);
  const server = buildServer(() => pool as never);

  try {
    await server.start();
    await vi.waitFor(
      () => {
        expect(observed.listCalls).toBeGreaterThanOrEqual(1);
        expect(
          server.app.appHealth?.findings != null ||
            warnings.lines().some((line) => /startup check failed/.test(line)),
        ).toBe(true);
      },
      { timeout: 1000 },
    );
  } finally {
    await server.stop();
  }

  return (await installations.list()).map((row) => row.installationId).sort();
}
