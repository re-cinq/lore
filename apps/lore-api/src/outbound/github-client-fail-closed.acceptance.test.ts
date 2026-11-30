import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";

const appAuth = vi.hoisted(() => ({
  create: vi.fn(),
  auth: vi.fn(),
}));

vi.mock("@octokit/auth-app", () => ({
  createAppAuth: (options: unknown) => {
    appAuth.create(options);

    return appAuth.auth;
  },
}));

const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");
const SUSPENDED_AT = new Date("2026-11-20T00:00:00.000Z");

async function multiOrgClient() {
  vi.resetModules();
  vi.stubEnv("GITHUB_ORG", "acme-corp");
  vi.stubEnv("GITHUB_ORGS", "acme-corp,re-cinq");
  vi.stubEnv("GITHUB_APP_ID", "1");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "key");
  vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "99999999");
  vi.stubEnv("GITHUB_TOKEN", "personal-token");
  appAuth.auth.mockResolvedValue({ token: "installation-token" });

  return import("./github-client.js");
}

async function suspendedReCinq(): Promise<InMemoryGithubInstallations> {
  const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

  await installations.upsert({
    installationId: "82222222",
    accountLogin: "re-cinq",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: SUSPENDED_AT,
  });

  return installations;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("lore-api GitHub client multi-organization fail-closed resolution", () => {
  it("getOctokit refuses a repo whose org has no installation on a multi-org install, naming the org, and builds no App auth", async () => {
    const { getOctokit } = await multiOrgClient();
    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

    await expect(
      getOctokit({ repo: "re-cinq/lore", installations }),
    ).rejects.toThrow(/organization_not_connected.*re-cinq/);
    expect(appAuth.create).not.toHaveBeenCalled();
  });

  it("getGitHubToken refuses a repo whose org installation is suspended, naming the org, and never answers the env installation's or GITHUB_TOKEN", async () => {
    const { getGitHubToken } = await multiOrgClient();
    const installations = await suspendedReCinq();

    await expect(
      getGitHubToken({ repo: "re-cinq/lore", installations }),
    ).rejects.toThrow(/installation_suspended.*re-cinq/);
    expect(appAuth.auth).not.toHaveBeenCalled();
  });
});
