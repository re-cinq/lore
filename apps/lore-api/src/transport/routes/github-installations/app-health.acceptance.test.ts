import { createHash, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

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

describe("GitHub App startup health route (FR-146)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    delete process.env.LORE_DB_HOST;
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("answers checked false before the startup check runs, then returns missing_permissions and webhook_url_set once checked", async () => {
    configureAppCredentials();

    const permissionsWithoutGaps = { ...FULL_PERMISSIONS };

    delete permissionsWithoutGaps.members;
    delete permissionsWithoutGaps.secrets;

    stubGithubAppProbes({
      permissions: permissionsWithoutGaps,
      webhookResponse: jsonResponse({ content_type: "json", url: "" }),
    });

    const server = buildServer(() => makePool() as never);
    const beforeStart = await server.inject({
      method: "GET",
      url: "/api/github/app-health",
      headers: AUTH,
    });

    try {
      await server.start();
      const afterStart = await waitForCheckedHealth(server);

      expect({
        beforeStatus: beforeStart.statusCode,
        beforeBody: beforeStart.result,
        afterStatus: afterStart.statusCode,
        afterBody: afterStart.result,
      }).toEqual({
        beforeStatus: 200,
        beforeBody: {
          checked: false,
          missing_permissions: [],
          webhook_url_set: null,
        },
        afterStatus: 200,
        afterBody: {
          checked: true,
          missing_permissions: ["members", "secrets"],
          webhook_url_set: false,
        },
      });
    } finally {
      await server.stop();
    }
  });

  it("answers webhook_url_set null when GitHub refuses the webhook probe, and checked false when no App is configured", async () => {
    configureAppCredentials();
    stubGithubAppProbes({
      permissions: FULL_PERMISSIONS,
      webhookResponse: jsonResponse({ message: "error" }, 500),
    });

    const probeFailureServer = buildServer(() => makePool() as never);

    try {
      await probeFailureServer.start();
      const probeFailureResponse =
        await waitForCheckedHealth(probeFailureServer);

      expect({
        status: probeFailureResponse.statusCode,
        body: probeFailureResponse.result,
      }).toEqual({
        status: 200,
        body: {
          checked: true,
          missing_permissions: [],
          webhook_url_set: null,
        },
      });
    } finally {
      await probeFailureServer.stop();
    }

    delete process.env.GITHUB_APP_ID;
    delete process.env.GITHUB_APP_PRIVATE_KEY;
    delete process.env.GITHUB_APP_INSTALLATION_ID;

    const unconfiguredServer = buildServer(() => makePool() as never);

    try {
      await unconfiguredServer.start();
      const unconfiguredResponse =
        await waitForUncheckedHealth(unconfiguredServer);

      expect({
        status: unconfiguredResponse.statusCode,
        body: unconfiguredResponse.result,
      }).toEqual({
        status: 200,
        body: {
          checked: false,
          missing_permissions: [],
          webhook_url_set: null,
        },
      });
    } finally {
      await unconfiguredServer.stop();
    }
  });

  it("refuses callers without admin scope with 403", async () => {
    const readOnlyToken = "read-only-health-token";
    const pool = poolWithReadOnlyToken(readOnlyToken);
    const server = buildServer(() => pool);

    const response = await server.inject({
      method: "GET",
      url: "/api/github/app-health",
      headers: { authorization: `Bearer ${readOnlyToken}` },
    });

    expect(response.statusCode).toBe(403);
  });

  it("refuses a caller with no credential or a made-up one with 401", async () => {
    const server = buildServer(() => makePool() as never);

    const noCredential = await server.inject({
      method: "GET",
      url: "/api/github/app-health",
    });
    const madeUp = await server.inject({
      method: "GET",
      url: "/api/github/app-health",
      headers: { authorization: "Bearer made-up-health-token" },
    });

    expect([noCredential.statusCode, madeUp.statusCode]).toEqual([401, 401]);
  });

  it("keeps answering checked false when the startup check itself fails", async () => {
    configureAppCredentials();
    process.env.GITHUB_APP_PRIVATE_KEY = "not-a-private-key";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const server = buildServer(() => makePool() as never);

    try {
      await server.start();
      await vi.waitFor(
        () =>
          expect(warn).toHaveBeenCalledWith(
            "[github-app] startup check failed",
            expect.anything(),
          ),
        { timeout: 500 },
      );
      const response = await server.inject({
        method: "GET",
        url: "/api/github/app-health",
        headers: AUTH,
      });

      expect({ status: response.statusCode, body: response.result }).toEqual({
        status: 200,
        body: {
          checked: false,
          missing_permissions: [],
          webhook_url_set: null,
        },
      });
    } finally {
      await server.stop();
    }
  });
});

function configureAppCredentials(): void {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });

  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = keys.privateKey.export({
    type: "pkcs8",
    format: "pem",
  }) as string;
  process.env.GITHUB_APP_INSTALLATION_ID = "987654";
}

function stubGithubAppProbes(options: {
  permissions: Record<string, string>;
  webhookResponse: Response;
}): void {
  globalThis.fetch = async (input) => {
    const pathname = requestPath(input);

    if (pathname === "/app/installations/987654") {
      return jsonResponse({ id: 987654, permissions: options.permissions });
    }

    if (pathname === "/app/hook/config") {
      return options.webhookResponse.clone();
    }

    return jsonResponse({ message: "Not Found" }, 404);
  };
}

function waitForCheckedHealth(server: ReturnType<typeof buildServer>) {
  return pollAppHealth(server, (checked) => expect(checked).toBe(true));
}

function waitForUncheckedHealth(server: ReturnType<typeof buildServer>) {
  return pollAppHealth(server, (checked) => expect(checked).toBe(false));
}

async function pollAppHealth(
  server: ReturnType<typeof buildServer>,
  assertChecked: (checked: boolean | undefined) => void,
) {
  let latest = await server.inject({
    method: "GET",
    url: "/api/github/app-health",
    headers: AUTH,
  });

  await vi.waitFor(
    async () => {
      latest = await server.inject({
        method: "GET",
        url: "/api/github/app-health",
        headers: AUTH,
      });

      if (latest.statusCode !== 200) {
        return;
      }

      const body = latest.result as { checked?: boolean } | null;

      assertChecked(body?.checked);
    },
    { timeout: 500 },
  );

  return latest;
}

function poolWithReadOnlyToken(rawToken: string): Pool {
  const expectedHash = createHash("sha256").update(rawToken).digest("hex");
  const fixedDate = new Date("2026-11-24T00:00:00.000Z");
  const pool = makePool();

  pool.query.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (!sql.includes("pipeline.api_tokens") || params?.[0] !== expectedHash) {
      return { rows: [] };
    }

    return {
      rows: [
        {
          id: "tok-read-only",
          scopes: ["read"],
          kind: "service",
          login: null,
          displayName: null,
          avatarUrl: null,
          repos: [],
          github_repo_ids: null,
          github_id: null,
          membership_checked_at: null,
          reposRefreshedAt: null,
          encryptedTokens: null,
          startedAt: fixedDate,
          expiresAt: null,
        },
      ],
    };
  });

  return pool as unknown as Pool;
}

function requestPath(input: Parameters<typeof fetch>[0]): string {
  const raw =
    typeof input === "string" || input instanceof URL ? input : input.url;

  return new URL(raw).pathname;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
