import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { generateKeyPairSync } from "node:crypto";
import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import { productionPackDeps } from "./production-pack-deps.js";

const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();

describe("productionPackDeps multi-organization pack reads", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fetches the pack using the pack repository owner's recorded installation and falls back to GITHUB_APP_INSTALLATION_ID when absent", async () => {
    const installations = await seedInstallations();
    const pool = installationsPool(installations);
    const { mintedInstallations, repoAuthHeaders } = stubPackGitHubFetch();
    const baseEnv = packEnv();

    const recorded = await productionPackDeps(pool, {
      ...baseEnv,
      LORE_PACK_REPO: "Acme-Corp/lore-pack",
    }).fetch();
    const fallback = await productionPackDeps(pool, {
      ...baseEnv,
      LORE_PACK_REPO: "fallback-org/lore-pack",
    }).fetch();

    expect({
      recorded,
      fallback,
      mintedInstallations,
      repoAuthHeaders,
    }).toEqual({
      recorded: {
        commit: "c0ffee1",
        files: [{ path: "triage/pipeline.yaml", text: "line: {}" }],
      },
      fallback: {
        commit: "c0ffee1",
        files: [{ path: "triage/pipeline.yaml", text: "line: {}" }],
      },
      mintedInstallations: ["81111111", "99999999"],
      repoAuthHeaders: {
        "Acme-Corp/lore-pack:ref": "token ghs_inst_81111111",
        "Acme-Corp/lore-pack:tree": "token ghs_inst_81111111",
        "Acme-Corp/lore-pack:file": "token ghs_inst_81111111",
        "fallback-org/lore-pack:ref": "token ghs_inst_99999999",
        "fallback-org/lore-pack:tree": "token ghs_inst_99999999",
        "fallback-org/lore-pack:file": "token ghs_inst_99999999",
      },
    });
  });

  it("refuses rather than falling back to GITHUB_APP_INSTALLATION_ID when the owner's recorded installation cannot mint a token", async () => {
    const installations = await seedInstallations();
    const pool = installationsPool(installations);
    const { mintedInstallations, repoAuthHeaders } = stubPackGitHubFetch({
      refuseMintFor: "83333333",
    });

    await installations.upsert({
      installationId: "83333333",
      accountLogin: "broken-org",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: null,
    });

    await expect(
      productionPackDeps(pool, {
        ...packEnv(),
        LORE_PACK_REPO: "broken-org/lore-pack",
      }).fetch(),
    ).rejects.toMatchObject({ status: 404 });
    expect({
      mintedInstallations,
      fellBackToEnv: mintedInstallations.includes("99999999"),
      repoAuthHeaders,
    }).toEqual({
      mintedInstallations: ["83333333"],
      fellBackToEnv: false,
      repoAuthHeaders: {},
    });
  });

  it("refuses rather than falling back to GITHUB_APP_INSTALLATION_ID when the lore.github_installations lookup errors", async () => {
    const { mintedInstallations, repoAuthHeaders } = stubPackGitHubFetch();
    const pool = {
      query: async () => {
        throw new Error("connection terminated");
      },
    } as unknown as Pool;

    await expect(
      productionPackDeps(pool, {
        ...packEnv(),
        LORE_PACK_REPO: "Acme-Corp/lore-pack",
      }).fetch(),
    ).rejects.toThrow("connection terminated");
    expect({ mintedInstallations, repoAuthHeaders }).toEqual({
      mintedInstallations: [],
      repoAuthHeaders: {},
    });
  });
});

function packEnv(): Record<string, string> {
  return {
    FLOOR_API_URL: "http://floor.test",
    FLOOR_SERVICE_TOKEN: "floor-token",
    GITHUB_APP_ID: "12345",
    GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
    GITHUB_APP_INSTALLATION_ID: "99999999",
    LORE_PACK_REF: "main",
  };
}

async function seedInstallations(): Promise<InMemoryGithubInstallations> {
  const store = new InMemoryGithubInstallations(() => INSTALLED_AT);

  await store.upsert({
    installationId: "81111111",
    accountLogin: "acme-corp",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });

  return store;
}

function installationsPool(installations: InMemoryGithubInstallations): Pool {
  return {
    query: async <T>(
      text: string,
      params: unknown[] = [],
    ): Promise<{ rows: T[] }> => {
      enforceTrue(
        text.includes("lore.github_installations"),
        Error,
        `Unexpected SQL query: ${text}`,
      );

      if (text.includes("lower(account_login) = lower($1)")) {
        const found = await installations.findByAccount(String(params[0]));

        return { rows: (found ? [toInstallationRow(found)] : []) as T[] };
      }

      const all = await installations.list();

      return { rows: all.map(toInstallationRow) as T[] };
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

interface PackFetchState {
  refuseMintFor?: string;
  mintedInstallations: string[];
  repoAuthHeaders: Record<string, string>;
}

function stubPackGitHubFetch(opts: { refuseMintFor?: string } = {}) {
  const state: PackFetchState = {
    refuseMintFor: opts.refuseMintFor,
    mintedInstallations: [],
    repoAuthHeaders: {},
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const { pathname } = new URL(
        typeof input === "string" ? input : input.toString(),
      );

      return routeGitHubRequest(
        decodeURIComponent(pathname),
        authorizationOf(input, init),
        state,
      );
    }),
  );

  return {
    mintedInstallations: state.mintedInstallations,
    repoAuthHeaders: state.repoAuthHeaders,
  };
}

function routeGitHubRequest(
  pathname: string,
  authHeader: string,
  state: PackFetchState,
): Response {
  const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
    pathname,
  );

  if (tokenMatch) {
    state.mintedInstallations.push(tokenMatch[1]);

    return tokenMatch[1] === state.refuseMintFor
      ? jsonResponse(404, { message: "Not Found" })
      : jsonResponse(201, {
          token: `ghs_inst_${tokenMatch[1]}`,
          expires_at: "2099-01-01T00:00:00Z",
        });
  }

  return routePackReadRequest(pathname, authHeader, state.repoAuthHeaders);
}

function routePackReadRequest(
  pathname: string,
  authHeader: string,
  repoAuthHeaders: Record<string, string>,
): Response {
  const refMatch = /^\/repos\/([^/]+\/[^/]+)\/git\/ref\/heads\/main$/.exec(
    pathname,
  );

  if (refMatch) {
    repoAuthHeaders[`${refMatch[1]}:ref`] = authHeader;

    return jsonResponse(200, { object: { sha: "c0ffee1" } });
  }

  const treeMatch = /^\/repos\/([^/]+\/[^/]+)\/git\/trees\/c0ffee1$/.exec(
    pathname,
  );

  if (treeMatch) {
    repoAuthHeaders[`${treeMatch[1]}:tree`] = authHeader;

    return jsonResponse(200, {
      truncated: false,
      tree: [{ type: "blob", path: "triage/pipeline.yaml" }],
    });
  }

  return routePackFileRequest(pathname, authHeader, repoAuthHeaders);
}

function routePackFileRequest(
  pathname: string,
  authHeader: string,
  repoAuthHeaders: Record<string, string>,
): Response {
  const fileMatch =
    /^\/repos\/([^/]+\/[^/]+)\/contents\/triage\/pipeline\.yaml$/.exec(
      pathname,
    );

  if (!fileMatch) {
    return jsonResponse(404, { message: `Unhandled ${pathname}` });
  }

  repoAuthHeaders[`${fileMatch[1]}:file`] = authHeader;

  return jsonResponse(200, {
    type: "file",
    encoding: "base64",
    content: Buffer.from("line: {}").toString("base64"),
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
