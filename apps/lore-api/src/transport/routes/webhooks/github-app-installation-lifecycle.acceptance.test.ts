import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";
import { onSessionEnded } from "../../../work/auth/session-ended.js";
import { GITHUB_APP_WEBHOOK_PATH } from "./webhook-github-app.js";

const APP_WEBHOOK_SECRET = "app-lifecycle-secret";
const FIXED_TIMESTAMP = new Date("2026-11-20T09:00:00.000Z");
const ORIGINAL_ENV = { ...process.env };

interface StoredInstallation {
  installation_id: string;
  account_login: string;
  account_type: "Organization" | "User";
  repository_selection: "all" | "selected";
  suspended_at: Date | null;
  installed_at: Date;
  updated_at: Date;
}

describe("GitHub App installation lifecycle webhooks (FR-553, FR-562)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.GITHUB_APP_WEBHOOK_SECRET = APP_WEBHOOK_SECRET;
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.GITHUB_ORGS = "acme-corp,re-cinq";
    process.env.GITHUB_ORG = "acme-corp";
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.restoreAllMocks();
  });

  it("syncs created, new_permissions_accepted, suspend, unsuspend, and deleted installation webhooks into lore.github_installations without operator action", async () => {
    const store = new Map<string, StoredInstallation>();

    seedInstallation(store, {
      installationId: "81111111",
      accountLogin: "acme-corp",
      repositorySelection: "all",
      suspendedAt: null,
    });

    const pool = installationsPool(store);
    const server = buildServer(() => pool);

    try {
      const steps = [
        await deliverAndInspect(server, "re-cinq", {
          action: "created",
          installation: {
            id: 82222222,
            account: { login: "re-cinq", type: "Organization" },
            repository_selection: "all",
            suspended_at: null,
          },
        }),
        await deliverAndInspect(server, "re-cinq", {
          action: "new_permissions_accepted",
          installation: {
            id: 82222222,
            account: { login: "re-cinq", type: "Organization" },
            repository_selection: "selected",
            suspended_at: null,
          },
        }),
        await deliverAndInspect(server, "re-cinq", {
          action: "suspend",
          installation: {
            id: 82222222,
            account: { login: "re-cinq", type: "Organization" },
            repository_selection: "selected",
            suspended_at: "2026-11-20T10:00:00Z",
          },
        }),
        await deliverAndInspect(server, "re-cinq", {
          action: "unsuspend",
          installation: {
            id: 82222222,
            account: { login: "re-cinq", type: "Organization" },
            repository_selection: "selected",
            suspended_at: null,
          },
        }),
        await deliverAndInspect(server, "re-cinq", {
          action: "deleted",
          installation: {
            id: 82222222,
            account: { login: "re-cinq", type: "Organization" },
            repository_selection: "selected",
            suspended_at: null,
          },
        }),
      ];

      expect(steps).toEqual([
        {
          status: 202,
          selection: "all",
          suspendedAt: null,
          logins: ["acme-corp", "re-cinq"],
        },
        {
          status: 202,
          selection: "selected",
          suspendedAt: null,
          logins: ["acme-corp", "re-cinq"],
        },
        {
          status: 202,
          selection: "selected",
          suspendedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
          logins: ["acme-corp", "re-cinq"],
        },
        {
          status: 202,
          selection: "selected",
          suspendedAt: null,
          logins: ["acme-corp", "re-cinq"],
        },
        {
          status: 202,
          selection: null,
          suspendedAt: "missing",
          logins: ["acme-corp"],
        },
      ]);
    } finally {
      await server.stop();
    }
  });

  it("refuses or ignores installation webhooks for organizations outside the operator allowlist without persisting them, while matching allowlisted logins case-insensitively", async () => {
    const store = new Map<string, StoredInstallation>();

    seedInstallation(store, {
      installationId: "81111111",
      accountLogin: "acme-corp",
      repositorySelection: "all",
      suspendedAt: null,
    });

    const pool = installationsPool(store);
    const server = buildServer(() => pool);

    try {
      const outsider = await postAndListLogins(server, {
        action: "created",
        installation: {
          id: 89999999,
          account: { login: "outsider-org", type: "Organization" },
          repository_selection: "all",
          suspended_at: null,
        },
      });

      expect(installationWrites(pool)).toEqual([]);
      expect({
        rejectedOrIgnored: [202, 403].includes(outsider.status),
        logins: outsider.logins,
      }).toEqual({
        rejectedOrIgnored: true,
        logins: ["acme-corp"],
      });

      const caseMatch = await postAndListLogins(server, {
        action: "created",
        installation: {
          id: 82222222,
          account: { login: "Re-Cinq", type: "Organization" },
          repository_selection: "selected",
          suspended_at: null,
        },
      });

      delete process.env.GITHUB_ORGS;
      process.env.GITHUB_ORG = "acme-corp";

      const singleOrgOutsider = await postAndListLogins(server, {
        action: "created",
        installation: {
          id: 87777777,
          account: { login: "secondary-org", type: "Organization" },
          repository_selection: "all",
          suspended_at: null,
        },
      });

      expect({
        caseMatchStatus: caseMatch.status,
        loginsAfterCaseMatch: caseMatch.logins,
        singleOrgOutsiderRejectedOrIgnored: [202, 403].includes(
          singleOrgOutsider.status,
        ),
        loginsAfterSingleOrgOutsider: singleOrgOutsider.logins,
      }).toEqual({
        caseMatchStatus: 202,
        loginsAfterCaseMatch: ["acme-corp", "Re-Cinq"],
        singleOrgOutsiderRejectedOrIgnored: true,
        loginsAfterSingleOrgOutsider: ["acme-corp", "Re-Cinq"],
      });
    } finally {
      await server.stop();
    }
  });
});

describe("GitHub App installation lifecycle webhooks refuse what they must not apply", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.GITHUB_APP_WEBHOOK_SECRET = APP_WEBHOOK_SECRET;
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.GITHUB_ORGS = "acme-corp,re-cinq";
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.restoreAllMocks();
  });

  const SUSPEND_ACME = {
    action: "suspend",
    installation: {
      id: 81111111,
      account: { login: "acme-corp", type: "Organization" },
      repository_selection: "all",
      suspended_at: "2026-11-20T10:00:00Z",
    },
  };

  it.each([
    ["no signature", undefined],
    ["a signature made with another secret", "not-the-app-secret"],
  ])(
    "refuses an installation delivery with %s and writes nothing",
    async (_label, secret) => {
      const store = new Map<string, StoredInstallation>();

      seedInstallation(store, {
        installationId: "81111111",
        accountLogin: "acme-corp",
        repositorySelection: "all",
        suspendedAt: null,
      });
      const before = JSON.stringify([...store.values()]);
      const pool = installationsPool(store);
      const server = buildServer(() => pool);

      try {
        const response = await injectInstallation(
          server,
          JSON.stringify(SUSPEND_ACME),
          secret,
        );

        expect(response.statusCode).toBe(401);
        expect(installationWrites(pool)).toEqual([]);
        expect(JSON.stringify([...store.values()])).toBe(before);
      } finally {
        await server.stop();
      }
    },
  );

  it("does not remove an allowlisted installation when an outside organization's deleted delivery names its id", async () => {
    const store = new Map<string, StoredInstallation>();

    seedInstallation(store, {
      installationId: "81111111",
      accountLogin: "acme-corp",
      repositorySelection: "all",
      suspendedAt: null,
    });
    const pool = installationsPool(store);
    const server = buildServer(() => pool);

    try {
      const response = await postInstallationEvent(server, {
        action: "deleted",
        installation: {
          id: 81111111,
          account: { login: "outsider-org", type: "Organization" },
          repository_selection: "all",
          suspended_at: null,
        },
      });

      expect([202, 403]).toContain(response.statusCode);
      expect(installationWrites(pool)).toEqual([]);
      expect([...store.keys()]).toEqual(["81111111"]);
    } finally {
      await server.stop();
    }
  });

  it.each([
    ["a body that is not JSON", "{not json"],
    [
      "an installation without an account",
      JSON.stringify({ action: "created", installation: { id: 83333333 } }),
    ],
    [
      "an account type outside Organization or User",
      JSON.stringify({
        action: "created",
        installation: {
          id: 83333333,
          account: { login: "re-cinq", type: "Enterprise" },
        },
      }),
    ],
    [
      "an action that is not a lifecycle action",
      JSON.stringify({
        action: "made_up",
        installation: {
          id: 83333333,
          account: { login: "re-cinq", type: "Organization" },
        },
      }),
    ],
  ])("persists nothing for %s", async (_label, body) => {
    const store = new Map<string, StoredInstallation>();
    const pool = installationsPool(store);
    const server = buildServer(() => pool);

    try {
      const response = await injectInstallation(
        server,
        body,
        APP_WEBHOOK_SECRET,
      );

      expect(response.statusCode).toBeLessThan(500);
      expect(installationWrites(pool)).toEqual([]);
      expect(store.size).toBe(0);
    } finally {
      await server.stop();
    }
  });

  it("refuses an allowlisted installation delivery with 503 when no database is configured", async () => {
    const ended: string[] = [];
    const unsubscribe = onSessionEnded((id) => {
      ended.push(id);
    });
    const server = buildServer(() => null);

    try {
      const response = await injectInstallation(
        server,
        JSON.stringify(SUSPEND_ACME),
        APP_WEBHOOK_SECRET,
      );

      expect(response.statusCode).toBe(503);
      expect(response.result).not.toEqual({ revoked: false });
      expect(ended).toEqual([]);
    } finally {
      unsubscribe();
      await server.stop();
    }
  });

  it("does not report an installation delivery accepted when the database write fails", async () => {
    const pool = makePool();

    pool.query.mockImplementation((rawSql: unknown) =>
      String(rawSql).includes("lore.github_installations")
        ? Promise.reject(new Error("connection reset"))
        : Promise.resolve({ rows: [], rowCount: 0 }),
    );
    const server = buildServer(() => pool as unknown as Pool);

    try {
      const response = await injectInstallation(
        server,
        JSON.stringify(SUSPEND_ACME),
        APP_WEBHOOK_SECRET,
      );

      expect(response.statusCode).toBe(500);
      expect(response.result).not.toEqual({ revoked: false });
    } finally {
      await server.stop();
    }
  });
});

async function deliverAndInspect(
  server: ReturnType<typeof buildServer>,
  accountLogin: string,
  payload: unknown,
) {
  const response = await postInstallationEvent(server, payload);
  const installations = await listInstallations(server);
  const record = findByLogin(installations, accountLogin);

  return {
    status: response.statusCode,
    selection: record?.repository_selection ?? null,
    suspendedAt: record ? record.suspended_at : "missing",
    logins: installations.map((entry) => entry.account_login),
  };
}

async function postAndListLogins(
  server: ReturnType<typeof buildServer>,
  payload: unknown,
) {
  const response = await postInstallationEvent(server, payload);
  const installations = await listInstallations(server);

  return {
    status: response.statusCode,
    logins: installations.map((entry) => entry.account_login),
  };
}

function installationWrites(pool: Pool): string[] {
  const query = pool.query as unknown as { mock: { calls: unknown[][] } };

  return query.mock.calls
    .map((call) => String(call[0]))
    .filter((sql) =>
      /^\s*(INSERT|UPDATE|DELETE)\b[\s\S]*lore\.github_installations/i.test(
        sql,
      ),
    );
}

function injectInstallation(
  server: ReturnType<typeof buildServer>,
  body: string,
  secret: string | undefined,
) {
  const headers: Record<string, string> = {
    "x-github-event": "installation",
    "x-github-delivery": "delivery-install-refusal",
  };

  if (secret !== undefined) {
    headers["x-hub-signature-256"] =
      "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
  }

  return server.inject({
    method: "POST",
    url: GITHUB_APP_WEBHOOK_PATH,
    headers,
    payload: body,
  });
}

function seedInstallation(
  store: Map<string, StoredInstallation>,
  input: {
    installationId: string;
    accountLogin: string;
    repositorySelection: "all" | "selected";
    suspendedAt: Date | null;
  },
): void {
  store.set(input.installationId, {
    installation_id: input.installationId,
    account_login: input.accountLogin,
    account_type: "Organization",
    repository_selection: input.repositorySelection,
    suspended_at: input.suspendedAt,
    installed_at: FIXED_TIMESTAMP,
    updated_at: FIXED_TIMESTAMP,
  });
}

function postInstallationEvent(
  server: ReturnType<typeof buildServer>,
  payload: unknown,
) {
  const body = JSON.stringify(payload);
  const signature =
    "sha256=" +
    createHmac("sha256", APP_WEBHOOK_SECRET).update(body).digest("hex");

  return server.inject({
    method: "POST",
    url: GITHUB_APP_WEBHOOK_PATH,
    headers: {
      "x-github-event": "installation",
      "x-github-delivery": "delivery-install-1",
      "x-hub-signature-256": signature,
    },
    payload: body,
  });
}

interface ListedInstallation {
  installation_id: string;
  account_login: string;
  account_type: string;
  repository_selection: string;
  suspended_at: string | null;
  connection_state?: string;
}

async function listInstallations(
  server: ReturnType<typeof buildServer>,
): Promise<ListedInstallation[]> {
  const response = await server.inject({
    method: "GET",
    url: "/api/github/installations",
    headers: AUTH,
  });

  return (JSON.parse(response.payload) as ListedInstallation[]).filter(
    (entry) => entry.connection_state !== "not_connected",
  );
}

function findByLogin(
  records: ListedInstallation[],
  accountLogin: string,
): ListedInstallation | undefined {
  return records.find(
    (record) =>
      record.account_login.toLowerCase() === accountLogin.toLowerCase(),
  );
}

function installationsPool(store: Map<string, StoredInstallation>): Pool {
  const pool = makePool();

  pool.query.mockImplementation(
    async (rawSql: unknown, params: unknown[] = []) => {
      const sql = String(rawSql);

      if (!sql.includes("lore.github_installations")) {
        return { rows: [], rowCount: 0 };
      }

      return executeInstallationsSql(store, sql, params);
    },
  );

  return pool as unknown as Pool;
}

function executeInstallationsSql(
  store: Map<string, StoredInstallation>,
  sql: string,
  params: unknown[],
): { rows: StoredInstallation[]; rowCount: number } {
  const normalized = sql.replace(/\s+/g, " ").trim();

  if (normalized.startsWith("INSERT INTO lore.github_installations")) {
    return upsertInstallation(store, params);
  }

  if (normalized.startsWith("UPDATE lore.github_installations")) {
    return updateInstallation(store, normalized, params);
  }

  if (normalized.startsWith("DELETE FROM lore.github_installations")) {
    return deleteInstallation(store, normalized, params);
  }

  return selectInstallations(store, normalized, params);
}

function upsertInstallation(
  store: Map<string, StoredInstallation>,
  params: unknown[],
): { rows: StoredInstallation[]; rowCount: number } {
  const installationId = String(params[0]);
  const existing = store.get(installationId);
  const at = toDateOrFallback(params[5], FIXED_TIMESTAMP);
  const suspendedAt = params[4] ? toDateOrFallback(params[4], at) : null;
  const record: StoredInstallation = {
    installation_id: installationId,
    account_login: String(params[1]),
    account_type: params[2] as "Organization" | "User",
    repository_selection: params[3] as "all" | "selected",
    suspended_at: suspendedAt,
    installed_at: existing?.installed_at ?? at,
    updated_at: at,
  };

  store.set(installationId, record);

  return { rows: [record], rowCount: 1 };
}

function updateInstallation(
  store: Map<string, StoredInstallation>,
  sql: string,
  params: unknown[],
): { rows: StoredInstallation[]; rowCount: number } {
  const matching = findMatchingRecords(store, sql, params);
  const setClause = extractSetClause(sql);
  const suspendedAt = readSuspendedAtAssignment(setClause, params);
  const updatedAt = readUpdatedAtAssignment(setClause, params);

  for (const record of matching) {
    record.suspended_at = suspendedAt;
    record.updated_at = updatedAt;
  }

  return { rows: matching, rowCount: matching.length };
}

function deleteInstallation(
  store: Map<string, StoredInstallation>,
  sql: string,
  params: unknown[],
): { rows: StoredInstallation[]; rowCount: number } {
  const matching = findMatchingRecords(store, sql, params);

  for (const record of matching) {
    store.delete(record.installation_id);
  }

  return { rows: matching, rowCount: matching.length };
}

function selectInstallations(
  store: Map<string, StoredInstallation>,
  sql: string,
  params: unknown[],
): { rows: StoredInstallation[]; rowCount: number } {
  if (!sql.includes("WHERE")) {
    const rows = [...store.values()].sort((a, b) =>
      a.account_login.localeCompare(b.account_login),
    );

    return { rows, rowCount: rows.length };
  }

  const rows = findMatchingRecords(store, sql, params);

  return { rows, rowCount: rows.length };
}

function findMatchingRecords(
  store: Map<string, StoredInstallation>,
  sql: string,
  params: unknown[],
): StoredInstallation[] {
  const whereClause = sql.split("WHERE")[1] ?? "";
  const idMatch = whereClause.match(/installation_id\s*=\s*\$(\d+)/);

  if (idMatch) {
    const found = store.get(String(params[Number(idMatch[1]) - 1]));

    return found ? [found] : [];
  }

  return findByLoginParam(store, whereClause, params);
}

function findByLoginParam(
  store: Map<string, StoredInstallation>,
  whereClause: string,
  params: unknown[],
): StoredInstallation[] {
  const loginMatch = whereClause.match(
    /lower\(account_login\)\s*=\s*lower\(\$(\d+)\)/i,
  );

  if (!loginMatch) {
    return [];
  }

  const wanted = String(params[Number(loginMatch[1]) - 1]).toLowerCase();

  return [...store.values()].filter(
    (record) => record.account_login.toLowerCase() === wanted,
  );
}

function extractSetClause(sql: string): string {
  const afterSet = sql.split("SET")[1] ?? "";

  return afterSet.split("WHERE")[0] ?? "";
}

function readSuspendedAtAssignment(
  setClause: string,
  params: unknown[],
): Date | null {
  if (/suspended_at\s*=\s*NULL/i.test(setClause)) {
    return null;
  }

  const paramMatch = setClause.match(/suspended_at\s*=\s*\$(\d+)/i);

  if (!paramMatch) {
    return null;
  }

  const paramValue = params[Number(paramMatch[1]) - 1];

  return paramValue ? toDateOrFallback(paramValue, FIXED_TIMESTAMP) : null;
}

function readUpdatedAtAssignment(setClause: string, params: unknown[]): Date {
  const paramMatch = setClause.match(/updated_at\s*=\s*\$(\d+)/i);

  if (!paramMatch) {
    return FIXED_TIMESTAMP;
  }

  return toDateOrFallback(params[Number(paramMatch[1]) - 1], FIXED_TIMESTAMP);
}

function toDateOrFallback(input: unknown, fallback: Date): Date {
  if (input instanceof Date) {
    return input;
  }

  if (typeof input === "string" || typeof input === "number") {
    return new Date(input);
  }

  return fallback;
}
