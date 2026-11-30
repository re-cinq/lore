import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryGithubInstallations } from "../github-installations/github-installations-memory.js";
import { PlatformGitHub } from "./platform-github.js";

const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");
const SUSPENDED_AT = new Date("2026-11-20T00:00:00.000Z");
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();

describe("PlatformGitHub multi-organization fail-closed installation resolution", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fails closed with organization_not_connected naming the owner and asks GitHub nothing on a multi-org install when the owner has no installation, while preserving GITHUB_APP_INSTALLATION_ID fallback on a single-org install", async () => {
    const mintedInstallations = stubAccessTokenMinting();
    const emptyInstallations = new InMemoryGithubInstallations(
      () => INSTALLED_AT,
    );
    const singleOrg = new PlatformGitHub(
      {
        GITHUB_ORG: "acme-corp",
        GITHUB_APP_ID: "12345",
        GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
        GITHUB_APP_INSTALLATION_ID: "99999999",
      },
      emptyInstallations,
    );
    const singleToken =
      await singleOrg.getInstallationToken("acme-corp/service");
    const countAfterSingle = mintedInstallations.length;

    const multiInstallations = new InMemoryGithubInstallations(
      () => INSTALLED_AT,
    );

    await multiInstallations.upsert({
      installationId: "81111111",
      accountLogin: "acme-corp",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: null,
    });
    const multiOrg = new PlatformGitHub(
      {
        GITHUB_ORG: "acme-corp",
        GITHUB_ORGS: "acme-corp,re-cinq",
        GITHUB_APP_ID: "12345",
        GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
        GITHUB_APP_INSTALLATION_ID: "99999999",
      },
      multiInstallations,
    );

    const failureMessage = await captureFailureMessage(() =>
      multiOrg.getInstallationToken("re-cinq/lore"),
    );

    expect({
      singleToken,
      multiCalls: mintedInstallations.slice(countAfterSingle),
    }).toEqual({
      singleToken: "ghs_inst_99999999",
      multiCalls: [],
    });
    expect(failureMessage).toMatch(/organization_not_connected/);
    expect(failureMessage).toMatch(/re-cinq/i);
  });

  it("fails closed with installation_suspended naming the owner and asks GitHub nothing when the owner's installation is suspended", async () => {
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
      repositorySelection: "selected",
      suspendedAt: SUSPENDED_AT,
    });

    const mintedInstallations = stubAccessTokenMinting();
    const github = new PlatformGitHub(
      {
        GITHUB_ORG: "acme-corp",
        GITHUB_ORGS: "acme-corp,re-cinq",
        GITHUB_APP_ID: "12345",
        GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
        GITHUB_APP_INSTALLATION_ID: "99999999",
      },
      installations,
    );

    const failureMessage = await captureFailureMessage(() =>
      github.getInstallationToken("re-cinq/lore"),
    );
    const activeToken = await github.getInstallationToken("acme-corp/service");

    expect({ activeToken, mintedInstallations }).toEqual({
      activeToken: "ghs_inst_81111111",
      mintedInstallations: ["81111111"],
    });
    expect(failureMessage).toMatch(/installation_suspended/);
    expect(failureMessage).toMatch(/re-cinq/i);
  });

  it("refuses a write (createIssue) for a multi-org owner with no installation, naming the owner, and sends GitHub nothing", async () => {
    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

    await installations.upsert({
      installationId: "81111111",
      accountLogin: "acme-corp",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: null,
    });
    const fetchSpy = vi.fn(async () => jsonResponse(201, { number: 1 }));

    vi.stubGlobal("fetch", fetchSpy);
    const github = new PlatformGitHub(
      {
        GITHUB_ORG: "acme-corp",
        GITHUB_ORGS: "acme-corp,re-cinq",
        GITHUB_APP_ID: "12345",
        GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
        GITHUB_APP_INSTALLATION_ID: "99999999",
      },
      installations,
    );

    const failureMessage = await captureFailureMessage(() =>
      github.createIssue("re-cinq/lore", "title", "body"),
    );

    expect(failureMessage).toMatch(/organization_not_connected.*re-cinq/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses rather than falling back to GITHUB_APP_INSTALLATION_ID when the installations registry errors", async () => {
    const mintedInstallations = stubAccessTokenMinting();
    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

    vi.spyOn(installations, "findByAccount").mockRejectedValue(
      new Error("connection terminated"),
    );
    const github = new PlatformGitHub(
      {
        GITHUB_ORG: "acme-corp",
        GITHUB_ORGS: "acme-corp,re-cinq",
        GITHUB_APP_ID: "12345",
        GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
        GITHUB_APP_INSTALLATION_ID: "99999999",
      },
      installations,
    );

    const failureMessage = await captureFailureMessage(() =>
      github.getInstallationToken("re-cinq/lore"),
    );

    expect({ failureMessage, mintedInstallations }).toEqual({
      failureMessage: "connection terminated",
      mintedInstallations: [],
    });
  });

  it("fails closed with installation_token_mint_failed naming the owner when the owner's installation cannot mint a token, never using another installation, while leaving non-mint errors untouched", async () => {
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
      repositorySelection: "selected",
      suspendedAt: null,
    });
    const mintedInstallations = stubAccessTokenMinting({
      refuseMintFor: "82222222",
      issuesStatus: 422,
    });
    const github = new PlatformGitHub(
      {
        GITHUB_ORG: "acme-corp",
        GITHUB_ORGS: "acme-corp,re-cinq",
        GITHUB_APP_ID: "12345",
        GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
        GITHUB_APP_INSTALLATION_ID: "99999999",
      },
      installations,
    );

    const tokenFailure = await captureFailure(() =>
      github.getInstallationToken("re-cinq/lore"),
    );
    const issuesMintFailure = await captureFailure(() =>
      github.listIssues("re-cinq/lore"),
    );
    const activeToken = await github.getInstallationToken("acme-corp/service");
    const nonMintFailure = await captureFailure(() =>
      github.listIssues("acme-corp/service"),
    );

    expect({
      activeToken,
      mintedInstallations,
      tokenStatus: tokenFailure.status,
      issuesMintStatus: issuesMintFailure.status,
      nonMintFailure,
    }).toEqual({
      activeToken: "ghs_inst_81111111",
      mintedInstallations: ["82222222", "82222222", "81111111", "81111111"],
      tokenStatus: 403,
      issuesMintStatus: 403,
      nonMintFailure: { message: "Validation Failed", status: 422 },
    });
    expect(tokenFailure.message).toMatch(
      /installation_token_mint_failed.*re-cinq/i,
    );
    expect(issuesMintFailure.message).toMatch(
      /installation_token_mint_failed.*re-cinq/i,
    );
  });

  it("shares one cached client across owner case variants while separating clients by installation and owner so a mint failure on a shared installation names that second owner", async () => {
    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

    await installations.upsert({
      installationId: "81111111",
      accountLogin: "acme-corp",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: null,
    });
    const mintPolicy: { refuseMintFor?: string } = {};
    const mintedInstallations = stubAccessTokenMinting(mintPolicy);
    const github = new PlatformGitHub(
      {
        GITHUB_ORG: "acme-corp",
        GITHUB_APP_ID: "12345",
        GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
        GITHUB_APP_INSTALLATION_ID: "99999999",
      },
      installations,
    );

    const caseVariantIssues = [
      await github.listIssues("Acme-Corp/alpha"),
      await github.listIssues("acme-corp/beta"),
    ];

    expect({
      caseVariantIssues,
      mintedAfterCaseVariants: [...mintedInstallations],
    }).toEqual({
      caseVariantIssues: [[], []],
      mintedAfterCaseVariants: ["81111111"],
    });

    await installations.remove("81111111");
    await installations.upsert({
      installationId: "83333333",
      accountLogin: "acme-corp",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: null,
    });
    const sharedIssues = [
      await github.listIssues("acme-corp/gamma"),
      await github.listIssues("First-Shared/alpha"),
      await github.listIssues("first-shared/beta"),
    ];

    mintPolicy.refuseMintFor = "99999999";
    const secondSharedFailure = await captureFailure(() =>
      github.listIssues("second-shared/gamma"),
    );

    expect({
      sharedIssues,
      mintedInstallations,
      secondSharedStatus: secondSharedFailure.status,
    }).toEqual({
      sharedIssues: [[], [], []],
      mintedInstallations: ["81111111", "83333333", "99999999", "99999999"],
      secondSharedStatus: 403,
    });
    expect(secondSharedFailure.message).toMatch(
      /installation_token_mint_failed.*second-shared/i,
    );
  });
});

async function captureFailureMessage(
  action: () => Promise<unknown>,
): Promise<string> {
  return (await captureFailure(action)).message;
}

async function captureFailure(
  action: () => Promise<unknown>,
): Promise<{ message: string; status?: number }> {
  try {
    await action();

    return { message: "NO_ERROR_THROWN" };
  } catch (error) {
    return {
      message: error instanceof Error ? error.message : String(error),
      status: errorStatus(error),
    };
  }
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }

  return "status" in error && typeof error.status === "number"
    ? error.status
    : undefined;
}

function stubAccessTokenMinting(
  opts: { refuseMintFor?: string; issuesStatus?: number } = {},
): string[] {
  const minted: string[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const { pathname } = new URL(
        typeof input === "string" ? input : input.toString(),
      );
      const match = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
        pathname,
      );

      if (match) {
        minted.push(match[1]);

        return mintTokenResponse(match[1], opts.refuseMintFor);
      }

      return endpointResponse(pathname, opts.issuesStatus);
    }),
  );

  return minted;
}

function mintTokenResponse(
  installationId: string,
  refuseMintFor?: string,
): Response {
  if (installationId === refuseMintFor) {
    return jsonResponse(403, {
      message: "This installation has been suspended",
    });
  }

  return jsonResponse(201, {
    token: `ghs_inst_${installationId}`,
    expires_at: "2099-01-01T00:00:00Z",
  });
}

function endpointResponse(pathname: string, issuesStatus?: number): Response {
  if (pathname.endsWith("/issues")) {
    return issuesStatus
      ? jsonResponse(issuesStatus, { message: "Validation Failed" })
      : jsonResponse(200, []);
  }

  return jsonResponse(404, { message: `Unhandled ${pathname}` });
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
