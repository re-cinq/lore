import { generateKeyPairSync } from "node:crypto";
import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import { repoAccessPorts } from "./repo-access-ports.js";

const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");
const SUSPENDED_AT = new Date("2026-11-20T00:00:00.000Z");
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();

describe("repoAccessPorts per-owner installation and fail-closed resolution", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("resolves App-side permissionOnGitHub via each owner's installation and fails closed when a multi-org owner's installation is missing or suspended", async () => {
    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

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
      suspendedAt: SUSPENDED_AT,
    });

    const { mintedInstallations, permissionHeaders } =
      stubCollaboratorPermissionFetch();
    const pool = installationsPool(installations);
    const ports = repoAccessPorts(() => pool, {
      GITHUB_ORG: "acme-corp",
      GITHUB_ORGS: "acme-corp,re-cinq,third-org",
      GITHUB_APP_ID: "92001",
      GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
      GITHUB_APP_INSTALLATION_ID: "99999999",
    });

    const acmePermission = await ports.permissionOf("ana", "acme-corp/service");
    const suspendedMessage = await captureFailureMessage(() =>
      ports.permissionOf("ana", "re-cinq/lore"),
    );
    const missingMessage = await captureFailureMessage(() =>
      ports.permissionOf("ana", "third-org/tool"),
    );

    expect({
      acmePermission,
      mintedInstallations,
      permissionHeaders,
    }).toEqual({
      acmePermission: "write",
      mintedInstallations: ["81111111"],
      permissionHeaders: {
        "acme-corp/service": "token ghs_inst_81111111",
      },
    });
    expect(suspendedMessage).toMatch(
      /installation_suspended.*re-cinq|re-cinq.*installation_suspended/i,
    );
    expect(missingMessage).toMatch(
      /organization_not_connected.*third-org|third-org.*organization_not_connected/i,
    );
  });

  it("refuses App-side permissionOf rather than answering or falling back to GITHUB_APP_INSTALLATION_ID when the installations lookup errors", async () => {
    const fetchSpy = vi.fn(async () =>
      jsonResponse(200, { permission: "admin" }),
    );

    vi.stubGlobal("fetch", fetchSpy);
    const failingPool = {
      query: async () => {
        throw new Error("connection terminated");
      },
    } as unknown as Pool;
    const ports = repoAccessPorts(() => failingPool, {
      GITHUB_ORG: "acme-corp",
      GITHUB_ORGS: "acme-corp,re-cinq",
      GITHUB_APP_ID: "92002",
      GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
      GITHUB_APP_INSTALLATION_ID: "99999999",
    });

    const failureMessage = await captureFailureMessage(() =>
      ports.permissionOf("ana", "re-cinq/lore"),
    );

    expect(failureMessage).toBe("connection terminated");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

async function captureFailureMessage(
  action: () => Promise<unknown>,
): Promise<string> {
  try {
    await action();

    return "NO_ERROR_THROWN";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function installationsPool(installations: InMemoryGithubInstallations): Pool {
  return {
    query: async <T>(
      text: string,
      params: unknown[] = [],
    ): Promise<{ rows: T[] }> => {
      if (
        text.includes("lore.github_installations") &&
        text.includes("lower(account_login) = lower($1)")
      ) {
        const found = await installations.findByAccount(String(params[0]));

        return { rows: (found ? [toInstallationRow(found)] : []) as T[] };
      }

      return { rows: [] as T[] };
    },
  } as unknown as Pool;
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

function stubCollaboratorPermissionFetch() {
  const mintedInstallations: string[] = [];
  const permissionHeaders: Record<string, string> = {};

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const { pathname } = new URL(
        typeof input === "string" ? input : input.toString(),
      );
      const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
        pathname,
      );

      if (tokenMatch) {
        mintedInstallations.push(tokenMatch[1]);

        return jsonResponse(201, {
          token: `ghs_inst_${tokenMatch[1]}`,
          expires_at: "2099-01-01T00:00:00Z",
        });
      }

      const permMatch =
        /^\/repos\/([^/]+\/[^/]+)\/collaborators\/[^/]+\/permission$/.exec(
          pathname,
        );

      if (permMatch) {
        permissionHeaders[permMatch[1]] = authorizationOf(input, init);

        return jsonResponse(200, { permission: "write" });
      }

      return jsonResponse(404, { message: `Unhandled ${pathname}` });
    }),
  );

  return { mintedInstallations, permissionHeaders };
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
