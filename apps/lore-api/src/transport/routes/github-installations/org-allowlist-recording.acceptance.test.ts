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
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const INSTALLED_AT = new Date("2026-11-20T10:00:00.000Z");

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();

interface StubInstallation {
  id: number;
  account: { login: string; type: string };
  repository_selection: string;
  suspended_at: string | null;
}

describe("POST /api/github/installations organization allowlist (FR-550, FR-562, FR-585, FR-586, FR-588, FR-590)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("accepts POST /api/github/installations for allowlisted organizations in GITHUB_ORGS case-insensitively and refuses non-allowlisted accounts with 403 organization_not_configured without recording", async () => {
    process.env.GITHUB_ORG = "acme-corp";
    process.env.GITHUB_ORGS = "Acme-Corp, re-cinq";

    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);
    const pool = installationsPool(installations);

    stubInstallationLookups([
      {
        id: 81111111,
        account: { login: "Re-Cinq", type: "Organization" },
        repository_selection: "selected",
        suspended_at: null,
      },
      {
        id: 89999999,
        account: { login: "outsider-org", type: "Organization" },
        repository_selection: "all",
        suspended_at: null,
      },
    ]);

    const server = buildServer(() => pool as never);
    const refused = await server.inject({
      method: "POST",
      url: "/api/github/installations",
      headers: AUTH,
      payload: { installation_id: 89999999 },
    });
    const recordedBeforeAllow = await installations.list();
    const accepted = await server.inject({
      method: "POST",
      url: "/api/github/installations",
      headers: AUTH,
      payload: { installation_id: 81111111 },
    });
    const recordedAfterAllow = await installations.list();

    expect({
      refusedStatus: refused.statusCode,
      refusedBody: refused.result,
      recordedBeforeAllow,
      acceptedStatus: accepted.statusCode,
      recordedIds: recordedAfterAllow.map((row) => row.installationId),
    }).toEqual({
      refusedStatus: 403,
      refusedBody: { error: "organization_not_configured" },
      recordedBeforeAllow: [],
      acceptedStatus: 200,
      recordedIds: ["81111111"],
    });
  });

  it("defaults the POST /api/github/installations allowlist to GITHUB_ORG when GITHUB_ORGS is unset", async () => {
    delete process.env.GITHUB_ORGS;
    process.env.GITHUB_ORG = "acme-corp";

    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);
    const pool = installationsPool(installations);

    stubInstallationLookups([
      {
        id: 81111111,
        account: { login: "Acme-Corp", type: "Organization" },
        repository_selection: "all",
        suspended_at: null,
      },
      {
        id: 82222222,
        account: { login: "other-org", type: "Organization" },
        repository_selection: "all",
        suspended_at: null,
      },
    ]);

    const server = buildServer(() => pool as never);
    const refused = await server.inject({
      method: "POST",
      url: "/api/github/installations",
      headers: AUTH,
      payload: { installation_id: 82222222 },
    });
    const accepted = await server.inject({
      method: "POST",
      url: "/api/github/installations",
      headers: AUTH,
      payload: { installation_id: 81111111 },
    });
    const recorded = await installations.list();

    expect({
      refusedStatus: refused.statusCode,
      refusedBody: refused.result,
      acceptedStatus: accepted.statusCode,
      recordedIds: recorded.map((row) => row.installationId),
    }).toEqual({
      refusedStatus: 403,
      refusedBody: { error: "organization_not_configured" },
      acceptedStatus: 200,
      recordedIds: ["81111111"],
    });
  });

  it("refuses POST /api/github/installations with 403 organization_not_configured, recording nothing, when the operator named no organization at all", async () => {
    delete process.env.GITHUB_ORGS;
    delete process.env.GITHUB_ORG;

    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);
    const pool = installationsPool(installations);

    stubInstallationLookups([
      {
        id: 81111111,
        account: { login: "acme-corp", type: "Organization" },
        repository_selection: "all",
        suspended_at: null,
      },
    ]);

    const server = buildServer(() => pool as never);
    const refused = await server.inject({
      method: "POST",
      url: "/api/github/installations",
      headers: AUTH,
      payload: { installation_id: 81111111 },
    });

    expect({
      status: refused.statusCode,
      body: refused.result,
      recorded: await installations.list(),
    }).toEqual({
      status: 403,
      body: { error: "organization_not_configured" },
      recorded: [],
    });
  });
});

function stubInstallationLookups(entries: StubInstallation[]): void {
  globalThis.fetch = async (input) => {
    const raw =
      typeof input === "string" || input instanceof URL
        ? input.toString()
        : input.url;
    const { pathname } = new URL(raw);
    const match = /^\/app\/installations\/(\d+)$/.exec(pathname);

    if (match) {
      const found = entries.find((entry) => entry.id === Number(match[1]));

      return found
        ? jsonResponse(found, 200)
        : jsonResponse({ message: "Not Found" }, 404);
    }

    return jsonResponse({ message: "Not Found" }, 404);
  };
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
