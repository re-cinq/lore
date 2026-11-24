import { execFile } from "node:child_process";
import { createVerify, generateKeyPairSync } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { runUpgradeCheck } from "./upgrade-check.js";

const execFileAsync = promisify(execFile);

const REQUIRED_ENV_NAMES = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_INSTALLATION_ID",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "LORE_USER_TOKEN_ENCRYPTION_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_OAUTH_CLIENT_ID",
  "GITHUB_OAUTH_CLIENT_SECRET",
  "GITHUB_ORG",
] as const;

describe("Pre-upgrade GitHub App and Secret validation (FR-143, FR-443, FR-385, FR-444, FR-386, FR-473 to FR-475)", () => {
  it("approves an installation matching GITHUB_ORG with Members read and a working org-members probe using the App JWT and minted installation token", async () => {
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privateKeyPem = keys.privateKey.export({
      type: "pkcs8",
      format: "pem",
    }) as string;
    const publicKeyPem = keys.publicKey.export({
      type: "spki",
      format: "pem",
    }) as string;
    const env = validEnv(privateKeyPem);
    const observed = {
      installationJwtVerified: false,
      accessTokenJwtVerified: false,
      membersUsedMintedToken: false,
    };
    const fakeFetch = verifiedInstallationFetch(publicKeyPem, observed);

    const outcome = await runUpgradeCheck({ env, fetch: fakeFetch });

    expect({
      problems: outcome.problems,
      observed,
    }).toEqual({
      problems: [],
      observed: {
        installationJwtVerified: true,
        accessTokenJwtVerified: true,
        membersUsedMintedToken: true,
      },
    });
  });

  it("fails when the installation lookup fails, its account is not GITHUB_ORG, Members read is absent, or the org-members probe fails", async () => {
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privateKeyPem = keys.privateKey.export({
      type: "pkcs8",
      format: "pem",
    }) as string;
    const env = validEnv(privateKeyPem);

    const lookupFailure = await runUpgradeCheck({
      env,
      fetch: installationFetch({ installationStatus: 404 }),
    });
    const accountMismatch = await runUpgradeCheck({
      env,
      fetch: installationFetch({ accountLogin: "other-org" }),
    });
    const permissionLacking = await runUpgradeCheck({
      env,
      fetch: installationFetch({ permissions: { contents: "read" } }),
    });
    const probeFailure = await runUpgradeCheck({
      env,
      fetch: installationFetch({ membersStatus: 403 }),
    });

    expect({
      lookupFailed: lookupFailure.problems.some((line) =>
        /404|installation/i.test(line),
      ),
      accountMismatchFailed: accountMismatch.problems.some((line) =>
        /other-org|acme|account|org/i.test(line),
      ),
      permissionFailed: permissionLacking.problems.some((line) =>
        /members/i.test(line),
      ),
      probeFailed: probeFailure.problems.some((line) =>
        /403|members/i.test(line),
      ),
    }).toEqual({
      lookupFailed: true,
      accountMismatchFailed: true,
      permissionFailed: true,
      probeFailed: true,
    });
  });

  it("names every omitted required setting and Secret key at once alongside GitHub installation failures", async () => {
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privateKeyPem = keys.privateKey.export({
      type: "pkcs8",
      format: "pem",
    }) as string;

    const allOmitted = await runUpgradeCheck({
      env: {},
      fetch: installationFetch({}),
    });
    const allOmittedText = allOmitted.problems.join("\n");
    const reportedInEmptyEnv = REQUIRED_ENV_NAMES.filter((name) =>
      allOmittedText.includes(name),
    );

    const partialNames = [
      "GITHUB_APP_CLIENT_ID",
      "GITHUB_APP_CLIENT_SECRET",
      "LORE_USER_TOKEN_ENCRYPTION_KEY",
      "GITHUB_APP_WEBHOOK_SECRET",
      "GITHUB_OAUTH_CLIENT_ID",
      "GITHUB_OAUTH_CLIENT_SECRET",
    ] as const;

    const partialOmitted = await runUpgradeCheck({
      env: {
        GITHUB_APP_ID: "12345",
        GITHUB_APP_PRIVATE_KEY: privateKeyPem,
        GITHUB_APP_INSTALLATION_ID: "42",
        GITHUB_ORG: "acme",
        LORE_API_URL: "https://lore-api.example",
      },
      fetch: installationFetch({ permissions: { contents: "read" } }),
    });
    const partialText = partialOmitted.problems.join("\n");
    const reportedInPartialEnv = partialNames.filter((name) =>
      partialText.includes(name),
    );

    expect({
      reportedInEmptyEnv,
      reportedInPartialEnv,
      partialAlsoReportedMembers: /members/i.test(partialText),
    }).toEqual({
      reportedInEmptyEnv: [...REQUIRED_ENV_NAMES],
      reportedInPartialEnv: [...partialNames],
      partialAlsoReportedMembers: true,
    });
  });

  it("prints each problem with the lore prefix and exits 1 from upgrade-check-cli when required settings are omitted", async () => {
    const cliOutcome = await runCliWithEnv({
      PATH: process.env.PATH,
    });
    const loreLines = cliOutcome.output
      .split(/\r?\n/)
      .filter((line) => line.startsWith("[lore]"));
    const loreText = loreLines.join("\n");
    const reportedByCli = REQUIRED_ENV_NAMES.filter((name) =>
      loreText.includes(name),
    );

    expect({
      exitCode: cliOutcome.exitCode,
      reportedByCli,
    }).toEqual({
      exitCode: 1,
      reportedByCli: [...REQUIRED_ENV_NAMES],
    });
  });
});

function validEnv(privateKeyPem: string): Record<string, string> {
  return {
    GITHUB_APP_ID: "12345",
    GITHUB_APP_PRIVATE_KEY: privateKeyPem,
    GITHUB_APP_INSTALLATION_ID: "42",
    GITHUB_APP_CLIENT_ID: "Iv1.app-client",
    GITHUB_APP_CLIENT_SECRET: "app-client-secret",
    LORE_USER_TOKEN_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
    GITHUB_APP_WEBHOOK_SECRET: "app-webhook-secret",
    GITHUB_OAUTH_CLIENT_ID: "oauth-client",
    GITHUB_OAUTH_CLIENT_SECRET: "oauth-secret",
    GITHUB_ORG: "acme",
    LORE_API_URL: "https://lore-api.example",
  };
}

function verifiedInstallationFetch(
  publicKeyPem: string,
  observed: {
    installationJwtVerified: boolean;
    accessTokenJwtVerified: boolean;
    membersUsedMintedToken: boolean;
  },
): typeof fetch {
  return async (input, init) => {
    const url = requestUrl(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const auth = new Headers(init?.headers).get("authorization") ?? "";

    return routeVerifiedRequest({
      url,
      method,
      auth,
      publicKeyPem,
      observed,
    });
  };
}

function routeVerifiedRequest(input: {
  url: URL;
  method: string;
  auth: string;
  publicKeyPem: string;
  observed: {
    installationJwtVerified: boolean;
    accessTokenJwtVerified: boolean;
    membersUsedMintedToken: boolean;
  };
}): Response {
  if (
    input.method === "GET" &&
    input.url.pathname === "/app/installations/42"
  ) {
    input.observed.installationJwtVerified = verifyAppJwt(
      input.auth,
      input.publicKeyPem,
      "12345",
    );

    return jsonResponse({
      id: 42,
      account: { login: "acme", type: "Organization" },
      permissions: { members: "read" },
    });
  }

  if (
    input.method === "POST" &&
    input.url.pathname === "/app/installations/42/access_tokens"
  ) {
    input.observed.accessTokenJwtVerified = verifyAppJwt(
      input.auth,
      input.publicKeyPem,
      "12345",
    );

    return jsonResponse({ token: "ghs_install_tok" }, 201);
  }

  return answerMembersProbe(
    input.url,
    input.method,
    input.auth,
    input.observed,
  );
}

function answerMembersProbe(
  url: URL,
  method: string,
  auth: string,
  observed: { membersUsedMintedToken: boolean },
): Response {
  const isMembersProbe =
    method === "GET" &&
    url.pathname === "/orgs/acme/members" &&
    url.searchParams.get("per_page") === "1";

  if (!isMembersProbe) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  observed.membersUsedMintedToken = /^(?:Bearer|token) ghs_install_tok$/i.test(
    auth,
  );

  return jsonResponse([{ login: "ada" }]);
}

function installationFetch(options: {
  installationStatus?: number;
  accountLogin?: string;
  permissions?: Record<string, string>;
  membersStatus?: number;
}): typeof fetch {
  return async (input, init) => {
    const url = requestUrl(input);
    const method = (init?.method ?? "GET").toUpperCase();

    return routeInstallationRequest(url, method, options);
  };
}

function routeInstallationRequest(
  url: URL,
  method: string,
  options: {
    installationStatus?: number;
    accountLogin?: string;
    permissions?: Record<string, string>;
    membersStatus?: number;
  },
): Response {
  if (method === "GET" && url.pathname === "/app/installations/42") {
    return answerInstallation(options);
  }

  if (
    method === "POST" &&
    url.pathname === "/app/installations/42/access_tokens"
  ) {
    return jsonResponse({ token: "ghs_install_tok" }, 201);
  }

  return answerMembers(url, method, options.membersStatus);
}

function answerInstallation(options: {
  installationStatus?: number;
  accountLogin?: string;
  permissions?: Record<string, string>;
}): Response {
  if (options.installationStatus && options.installationStatus >= 400) {
    return jsonResponse({ message: "Not Found" }, options.installationStatus);
  }

  return jsonResponse({
    id: 42,
    account: {
      login: options.accountLogin ?? "acme",
      type: "Organization",
    },
    permissions: options.permissions ?? { members: "read" },
  });
}

function answerMembers(
  url: URL,
  method: string,
  membersStatus?: number,
): Response {
  const isMembersProbe =
    method === "GET" &&
    url.pathname === "/orgs/acme/members" &&
    url.searchParams.get("per_page") === "1";

  if (!isMembersProbe) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  const status = membersStatus ?? 200;

  if (status >= 400) {
    return jsonResponse({ message: "Forbidden" }, status);
  }

  return jsonResponse([{ login: "ada" }]);
}

function requestUrl(input: Parameters<typeof fetch>[0]): URL {
  if (typeof input === "string") {
    return new URL(input);
  }

  if (input instanceof URL) {
    return input;
  }

  return new URL(input.url);
}

function verifyAppJwt(
  authHeader: string,
  publicKeyPem: string,
  expectedIssuer: string,
): boolean {
  const match = /^Bearer\s+([^.\s]+)\.([^.\s]+)\.([^.\s]+)$/i.exec(
    authHeader.trim(),
  );

  if (!match) {
    return false;
  }

  const [, encodedHeader, encodedPayload, encodedSignature] = match;
  const verifier = createVerify("RSA-SHA256");

  verifier.update(`${encodedHeader}.${encodedPayload}`);

  if (!verifier.verify(publicKeyPem, encodedSignature, "base64url")) {
    return false;
  }

  const payload = JSON.parse(
    Buffer.from(encodedPayload, "base64url").toString("utf8"),
  ) as { iss?: unknown };

  return String(payload.iss) === expectedIssuer;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function runCliWithEnv(
  env: Record<string, string | undefined>,
): Promise<{ exitCode: number; output: string }> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(here, "../../../../..");
  const tsxBin = path.join(repoRoot, "node_modules/.bin/tsx");
  const cliPath = path.join(here, "upgrade-check-cli.ts");

  try {
    const { stdout, stderr } = await execFileAsync(tsxBin, [cliPath], {
      cwd: repoRoot,
      env,
      timeout: 15000,
    });

    return { exitCode: 0, output: `${stdout}\n${stderr}` };
  } catch (err) {
    const failed = err as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };

    return {
      exitCode: typeof failed.code === "number" ? failed.code : 1,
      output: `${failed.stdout ?? ""}\n${failed.stderr ?? ""}`,
    };
  }
}
