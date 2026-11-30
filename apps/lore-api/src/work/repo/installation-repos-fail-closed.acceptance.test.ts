import { generateKeyPairSync } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import { getInstallationRepos } from "./installation-repos.js";

const ENV_SNAPSHOT = { ...process.env };
const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");
const SUSPENDED_AT = new Date("2026-11-20T00:00:00.000Z");
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();

describe("getInstallationRepos single-org fallback and suspended skip", () => {
  afterEach(() => {
    process.env = { ...ENV_SNAPSHOT };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    process.env = { ...ENV_SNAPSHOT };
  });

  it("falls back to GITHUB_APP_INSTALLATION_ID only on single-org installs and skips suspended installations without calling GitHub", async () => {
    const mintedInstallations = stubInstallationReposFetch();
    const singleOrgResult = await runSingleOrgEmpty(mintedInstallations);
    const multiEmptyResult = await runMultiOrgEmpty(mintedInstallations);
    const mixedResult = await runMixedInstallations(mintedInstallations);

    expect({
      singleOrgResult,
      multiEmptyResult,
      mixedResult,
    }).toEqual({
      singleOrgResult: {
        repos: ["acme-corp/legacy-repo"],
        minted: ["99999999"],
      },
      multiEmptyResult: {
        repos: [],
        minted: [],
      },
      mixedResult: {
        repos: ["acme-corp/api"],
        minted: ["81111111"],
      },
    });
  });

  it("refuses rather than falling back to GITHUB_APP_INSTALLATION_ID when listing the recorded installations errors on a multi-org install", async () => {
    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

    vi.spyOn(installations, "list").mockRejectedValue(
      new Error("connection terminated"),
    );
    process.env.GITHUB_ORGS = "acme-corp,re-cinq";
    process.env.GITHUB_ORG = "acme-corp";
    process.env.GITHUB_APP_ID = "91004";
    process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
    process.env.GITHUB_APP_INSTALLATION_ID = "99999999";
    const mintedInstallations = stubInstallationReposFetch();

    await expect(getInstallationRepos(installations)).rejects.toThrow(
      "connection terminated",
    );
    expect(mintedInstallations).toEqual([]);
  });
});

async function runSingleOrgEmpty(mintedInstallations: string[]) {
  delete process.env.GITHUB_ORGS;
  process.env.GITHUB_ORG = "acme-corp";
  process.env.GITHUB_APP_ID = "91001";
  process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
  process.env.GITHUB_APP_INSTALLATION_ID = "99999999";

  const before = mintedInstallations.length;
  const emptyInstallations = new InMemoryGithubInstallations(
    () => INSTALLED_AT,
  );
  const repos = await getInstallationRepos(emptyInstallations);

  return {
    repos: repos.map((repo) => repo.full_name),
    minted: mintedInstallations.slice(before),
  };
}

async function runMultiOrgEmpty(mintedInstallations: string[]) {
  process.env.GITHUB_ORGS = "acme-corp,re-cinq";
  process.env.GITHUB_ORG = "acme-corp";
  process.env.GITHUB_APP_ID = "91002";
  process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
  process.env.GITHUB_APP_INSTALLATION_ID = "99999999";

  const before = mintedInstallations.length;
  const emptyInstallations = new InMemoryGithubInstallations(
    () => INSTALLED_AT,
  );
  const repos = await getInstallationRepos(emptyInstallations);

  return {
    repos: repos.map((repo) => repo.full_name),
    minted: mintedInstallations.slice(before),
  };
}

async function runMixedInstallations(mintedInstallations: string[]) {
  const mixedInstallations = new InMemoryGithubInstallations(
    () => INSTALLED_AT,
  );

  await mixedInstallations.upsert({
    installationId: "81111111",
    accountLogin: "acme-corp",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });
  await mixedInstallations.upsert({
    installationId: "82222222",
    accountLogin: "re-cinq",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: SUSPENDED_AT,
  });
  process.env.GITHUB_ORGS = "acme-corp,re-cinq";
  process.env.GITHUB_ORG = "acme-corp";
  process.env.GITHUB_APP_ID = "91003";
  process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
  process.env.GITHUB_APP_INSTALLATION_ID = "99999999";

  const before = mintedInstallations.length;
  const repos = await getInstallationRepos(mixedInstallations);

  return {
    repos: repos.map((repo) => repo.full_name),
    minted: mintedInstallations.slice(before),
  };
}

function stubInstallationReposFetch(): string[] {
  const minted: string[] = [];
  const reposByInstallation: Record<string, string[]> = {
    "81111111": ["acme-corp/api"],
    "82222222": ["re-cinq/suspended-repo"],
    "99999999": ["acme-corp/legacy-repo"],
  };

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
        minted.push(tokenMatch[1]);

        return jsonResponse(201, {
          token: `ghs_inst_${tokenMatch[1]}`,
          expires_at: "2099-01-01T00:00:00Z",
        });
      }

      if (pathname !== "/installation/repositories") {
        return jsonResponse(404, { message: `Unhandled ${pathname}` });
      }

      const auth = authorizationOf(input, init);
      const installationId = auth.replace(/^token ghs_inst_/, "");
      const fullNames = reposByInstallation[installationId] ?? [];

      return jsonResponse(200, {
        total_count: fullNames.length,
        repositories: fullNames.map((fullName) => {
          const [owner, name] = fullName.split("/");

          return { full_name: fullName, owner: { login: owner }, name };
        }),
      });
    }),
  );

  return minted;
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
