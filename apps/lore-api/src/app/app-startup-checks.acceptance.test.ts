import { createVerify, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "./build-server.js";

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
  variables: "write",
  workflows: "write",
};

describe("GitHub App startup permission and webhook checks (FR-065, FR-208)", () => {
  beforeEach(() => {
    delete process.env.LORE_DB_HOST;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("reads granted installation permissions from GET /app/installations/{installation_id} at startup and warns for each missing required permission", async () => {
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privateKeyPem = keys.privateKey.export({
      type: "pkcs8",
      format: "pem",
    }) as string;

    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = privateKeyPem;
    process.env.GITHUB_APP_INSTALLATION_ID = "987654";

    const permissionsWithoutRequired = { ...FULL_PERMISSIONS };

    delete permissionsWithoutRequired.members;
    delete permissionsWithoutRequired.pull_requests;

    const publicKeyPem = keys.publicKey.export({
      type: "spki",
      format: "pem",
    }) as string;
    const observed = stubAppProbes({
      publicKeyPem,
      permissions: permissionsWithoutRequired,
      webhookUrl: "https://lore-api.example/api/webhook/github-app",
    });
    const warnings = captureWarnings();
    const server = buildServer(() => null);

    try {
      await server.start();
      await vi.waitFor(
        () => {
          expect(observed.installationCalls).toBe(1);
          expect(
            warnings.lines().some((line) => /\bmembers\b/i.test(line)) &&
              warnings.lines().some((line) => /\bpull_requests\b/i.test(line)),
          ).toBe(true);
        },
        { timeout: 500 },
      );
      expect(observed.installationJwtVerified).toBe(true);
    } finally {
      await server.stop();
    }
  });

  it("reads App webhook config from GET /app/hook/config at startup and warns when no webhook address is set", async () => {
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privateKeyPem = keys.privateKey.export({
      type: "pkcs8",
      format: "pem",
    }) as string;
    const publicKeyPem = keys.publicKey.export({
      type: "spki",
      format: "pem",
    }) as string;

    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = privateKeyPem;
    process.env.GITHUB_APP_INSTALLATION_ID = "987654";

    const observed = stubAppProbes({
      publicKeyPem,
      permissions: FULL_PERMISSIONS,
      webhookUrl: "",
    });
    const warnings = captureWarnings();
    const server = buildServer(() => null);

    try {
      await server.start();
      await vi.waitFor(
        () => {
          expect(observed.hookConfigCalls).toBe(1);
          expect(warnings.lines().some((line) => /webhook/i.test(line))).toBe(
            true,
          );
        },
        { timeout: 500 },
      );
      expect(observed.hookJwtVerified).toBe(true);
    } finally {
      await server.stop();
    }
  });

  it("logs no missing-permission or webhook warning when all required permissions and webhook URL are configured, and still boots if GitHub refuses the probes", async () => {
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privateKeyPem = keys.privateKey.export({
      type: "pkcs8",
      format: "pem",
    }) as string;
    const publicKeyPem = keys.publicKey.export({
      type: "spki",
      format: "pem",
    }) as string;

    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = privateKeyPem;
    process.env.GITHUB_APP_INSTALLATION_ID = "987654";

    const healthyObserved = stubAppProbes({
      publicKeyPem,
      permissions: FULL_PERMISSIONS,
      webhookUrl: "https://lore-api.example/api/webhook/github-app",
    });
    const healthyWarnings = captureWarnings();
    const healthyServer = buildServer(() => null);

    try {
      await healthyServer.start();
      await vi.waitFor(
        () => {
          expect({
            installationCalls: healthyObserved.installationCalls,
            hookConfigCalls: healthyObserved.hookConfigCalls,
          }).toEqual({ installationCalls: 1, hookConfigCalls: 1 });
        },
        { timeout: 500 },
      );
      expect(
        healthyWarnings
          .lines()
          .filter((line) =>
            /missing.*permission|webhook|pull_requests|members/i.test(line),
          ),
      ).toEqual([]);
    } finally {
      await healthyServer.stop();
    }

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ message: "server error" }), {
        status: 500,
      });
    const failingServer = buildServer(() => null);

    try {
      await expect(failingServer.start()).resolves.toBeUndefined();
    } finally {
      await failingServer.stop();
    }
  });
});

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

function stubAppProbes(options: {
  publicKeyPem: string;
  permissions: Record<string, string>;
  webhookUrl: string;
}): {
  installationCalls: number;
  hookConfigCalls: number;
  installationJwtVerified: boolean;
  hookJwtVerified: boolean;
} {
  const observed = {
    installationCalls: 0,
    hookConfigCalls: 0,
    installationJwtVerified: false,
    hookJwtVerified: false,
  };

  globalThis.fetch = async (input, init) => {
    const pathname = requestPath(input);
    const bearer = bearerFrom(init?.headers);

    if (pathname === "/app/installations/987654") {
      observed.installationCalls += 1;
      observed.installationJwtVerified = verifyJwt(
        bearer,
        options.publicKeyPem,
      );

      return jsonResponse({ id: 987654, permissions: options.permissions });
    }

    if (pathname === "/app/hook/config") {
      observed.hookConfigCalls += 1;
      observed.hookJwtVerified = verifyJwt(bearer, options.publicKeyPem);

      return jsonResponse({
        content_type: "json",
        url: options.webhookUrl,
      });
    }

    return jsonResponse({ message: "Not Found" }, 404);
  };

  return observed;
}

function requestPath(input: Parameters<typeof fetch>[0]): string {
  const raw =
    typeof input === "string" || input instanceof URL ? input : input.url;

  return new URL(raw).pathname;
}

function bearerFrom(headers: HeadersInit | undefined): string {
  const auth = headers ? new Headers(headers).get("authorization") : null;

  return auth ? auth.replace(/^Bearer\s+/i, "") : "";
}

function verifyJwt(token: string, publicKeyPem: string): boolean {
  const parts = token.split(".");

  if (parts.length !== 3) {
    return false;
  }
  const [header, payload, signature] = parts;

  return createVerify("RSA-SHA256")
    .update(`${header}.${payload}`)
    .verify(publicKeyPem, signature, "base64url");
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
