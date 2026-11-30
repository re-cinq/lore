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
const INSTALLED_AT = new Date("2026-11-20T10:00:00.000Z");
const SUSPENDED_AT = new Date("2026-11-21T12:00:00.000Z");

describe("GET /api/github/installations allowlisted unconnected organizations (FR-594)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.restoreAllMocks();
  });

  it("includes allowlisted organizations in GITHUB_ORGS without a recorded installation marked as not connected while preserving connected and suspended installations", async () => {
    process.env.GITHUB_ORG = "acme-corp";
    process.env.GITHUB_ORGS = "Acme-Corp, re-cinq, labs-sandbox, pending-org";

    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

    await installations.upsert({
      installationId: "81111111",
      accountLogin: "acme-corp",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: null,
    });
    await installations.upsert({
      installationId: "83333333",
      accountLogin: "labs-sandbox",
      accountType: "Organization",
      repositorySelection: "selected",
      suspendedAt: SUSPENDED_AT,
    });

    const pool = installationsPool(installations);
    const response = await buildServer(() => pool as never).inject({
      method: "GET",
      url: "/api/github/installations",
      headers: AUTH,
    });

    expect({
      status: response.statusCode,
      accounts: sortedByLogin(
        JSON.parse(response.payload) as Record<string, unknown>[],
      ),
    }).toEqual({
      status: 200,
      accounts: [
        {
          account_login: "acme-corp",
          connection_state: "connected",
          installation_id: "81111111",
          account_type: "Organization",
          repository_selection: "all",
          suspended_at: null,
          installed_at: INSTALLED_AT.toISOString(),
          updated_at: INSTALLED_AT.toISOString(),
        },
        {
          account_login: "labs-sandbox",
          connection_state: "suspended",
          installation_id: "83333333",
          account_type: "Organization",
          repository_selection: "selected",
          suspended_at: SUSPENDED_AT.toISOString(),
          installed_at: INSTALLED_AT.toISOString(),
          updated_at: INSTALLED_AT.toISOString(),
        },
        {
          account_login: "pending-org",
          connection_state: "not_connected",
        },
        {
          account_login: "re-cinq",
          connection_state: "not_connected",
        },
      ],
    });
  });

  it("marks the single GITHUB_ORG organization as not connected when GITHUB_ORGS is unset and no installation is recorded", async () => {
    delete process.env.GITHUB_ORGS;
    process.env.GITHUB_ORG = "sole-org";

    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);
    const pool = installationsPool(installations);
    const response = await buildServer(() => pool as never).inject({
      method: "GET",
      url: "/api/github/installations",
      headers: AUTH,
    });

    expect({
      status: response.statusCode,
      accounts: sortedByLogin(
        JSON.parse(response.payload) as Record<string, unknown>[],
      ),
    }).toEqual({
      status: 200,
      accounts: [
        {
          account_login: "sole-org",
          connection_state: "not_connected",
        },
      ],
    });
  });

  it("refuses a caller with no credential or a made-up one with 401 and reveals no allowlisted organization", async () => {
    process.env.GITHUB_ORGS = "secret-pending-org";

    const pool = installationsPool(
      new InMemoryGithubInstallations(() => INSTALLED_AT),
    );
    const server = buildServer(() => pool as never);
    const noCredential = await server.inject({
      method: "GET",
      url: "/api/github/installations",
    });

    expect(pool.query).not.toHaveBeenCalled();

    const madeUp = await server.inject({
      method: "GET",
      url: "/api/github/installations",
      headers: { authorization: "Bearer made-up-token" },
    });

    const installationQueries = pool.query.mock.calls
      .map(([sql]) => String(sql))
      .filter((sql) => sql.includes("lore.github_installations"));

    expect({
      statuses: [noCredential.statusCode, madeUp.statusCode],
      leaked: [noCredential.payload, madeUp.payload].some((payload) =>
        payload.includes("secret-pending-org"),
      ),
      installationQueries,
    }).toEqual({
      statuses: [401, 401],
      leaked: false,
      installationQueries: [],
    });
  });

  it("answers with an error and reveals no allowlisted organization when the installations query fails", async () => {
    process.env.GITHUB_ORGS = "secret-pending-org";

    const pool = makePool();

    pool.query.mockRejectedValue(new Error("connection terminated"));

    const response = await buildServer(() => pool as never).inject({
      method: "GET",
      url: "/api/github/installations",
      headers: AUTH,
    });

    expect({
      failed: response.statusCode >= 500,
      leaked: response.payload.includes("secret-pending-org"),
    }).toEqual({ failed: true, leaked: false });
  });

  it("answers 503 and reveals no allowlisted organization when there is no database", async () => {
    process.env.GITHUB_ORGS = "secret-pending-org";

    const response = await buildServer(() => null).inject({
      method: "GET",
      url: "/api/github/installations",
      headers: AUTH,
    });

    expect({
      status: response.statusCode,
      leaked: response.payload.includes("secret-pending-org"),
    }).toEqual({ status: 503, leaked: false });
  });
});

function sortedByLogin(rows: Record<string, unknown>[]) {
  return rows
    .map(summarizeEntry)
    .sort((a, b) =>
      a.account_login
        .toLowerCase()
        .localeCompare(b.account_login.toLowerCase()),
    );
}

function summarizeEntry(row: Record<string, unknown>) {
  const state = connectionStateOf(row);
  const login = String(row.account_login);

  if (state === "connected" || state === "suspended") {
    return {
      account_login: login,
      connection_state: state,
      installation_id: row.installation_id,
      account_type: row.account_type,
      repository_selection: row.repository_selection,
      suspended_at: row.suspended_at,
      installed_at: row.installed_at,
      updated_at: row.updated_at,
    };
  }

  return {
    account_login: login,
    connection_state: state,
  };
}

function connectionStateOf(row: Record<string, unknown>): string {
  const marker = markerOf(row);

  if (marker === "not_connected" || row.connected === false) {
    return row.installation_id == null ? "not_connected" : "contradictory";
  }

  if (row.installation_id == null && marker === undefined) {
    return "not_connected";
  }

  return recordedStateOf(row, marker);
}

function markerOf(row: Record<string, unknown>): string | undefined {
  const raw = row.status ?? row.state;

  if (raw === "not-connected" || raw === "not_connected") {
    return "not_connected";
  }

  return typeof raw === "string" ? raw : undefined;
}

function recordedStateOf(
  row: Record<string, unknown>,
  marker: string | undefined,
): string {
  if (typeof row.installation_id !== "string" || row.installation_id === "") {
    return "absent-id";
  }

  if (row.connected === false) {
    return "contradictory";
  }

  return row.suspended_at !== null
    ? suspendedMarker(marker)
    : activeMarker(marker);
}

function suspendedMarker(marker: string | undefined): string {
  if (marker === undefined || marker === "suspended") {
    return "suspended";
  }

  return `unexpected:${marker}`;
}

function activeMarker(marker: string | undefined): string {
  if (
    marker === undefined ||
    marker === "connected" ||
    marker === "installed"
  ) {
    return "connected";
  }

  return `unexpected:${marker}`;
}

function installationsPool(installations: InMemoryGithubInstallations) {
  const pool = makePool();

  pool.query.mockImplementation(async (rawSql: string) => {
    const sql = String(rawSql);

    if (sql.includes("lore.github_installations")) {
      const all = await installations.list();

      return {
        rows: all.map((entry: GithubInstallation) =>
          toRow(GITHUB_INSTALLATION_COLUMNS, entry),
        ),
        rowCount: all.length,
      };
    }

    return { rows: [], rowCount: 0 };
  });

  return pool;
}
