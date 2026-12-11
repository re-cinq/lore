import { describe, it, expect, vi } from "vitest";

const listReposAccessibleToInstallation = vi.fn();

vi.mock("../../outbound/github-client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../outbound/github-client.js")>()),
  getOctokit: async () => ({
    rest: { apps: { listReposAccessibleToInstallation } },
  }),
}));

import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import { getInstallationRepos } from "./installation-repos.js";

const repositories = (count: number, owner: string | null) =>
  Array.from({ length: count }, (_, index) => ({
    full_name: `re-cinq/repo-${owner ?? "bare"}-${index}`,
    owner: { login: owner },
    name: `repo-${owner ?? "bare"}-${index}`,
  }));

describe("getInstallationRepos", () => {
  it("reads a second page when the first holds 100 repos and returns all 101", async () => {
    listReposAccessibleToInstallation
      .mockResolvedValueOnce({
        data: { repositories: repositories(100, "re-cinq") },
      })
      .mockResolvedValueOnce({
        data: { repositories: repositories(1, "last") },
      });

    const repos = await getInstallationRepos();

    expect(repos).toHaveLength(101);
    expect(listReposAccessibleToInstallation).toHaveBeenCalledTimes(2);
  });

  it("takes the owner from the full name when GitHub leaves the login empty", async () => {
    listReposAccessibleToInstallation.mockReset().mockResolvedValueOnce({
      data: { repositories: repositories(1, null) },
    });

    expect(await getInstallationRepos()).toEqual([
      {
        full_name: "re-cinq/repo-bare-0",
        owner: "re-cinq",
        name: "repo-bare-0",
      },
    ]);
  });

  it("returns re-cinq's repos when GitHub refuses the suspended acme-corp installation", async () => {
    const installations = new InMemoryGithubInstallations(
      () => new Date("2026-11-21T00:00:00.000Z"),
    );

    for (const [installationId, accountLogin] of [
      ["81111111", "acme-corp"],
      ["82222222", "re-cinq"],
    ]) {
      await installations.upsert({
        installationId,
        accountLogin,
        accountType: "Organization",
        repositorySelection: "all",
        suspendedAt: null,
      });
    }
    listReposAccessibleToInstallation
      .mockReset()
      .mockRejectedValueOnce(new Error("This installation has been suspended"))
      .mockResolvedValueOnce({
        data: { repositories: repositories(1, "re-cinq") },
      });

    expect(await getInstallationRepos(installations)).toEqual([
      {
        full_name: "re-cinq/repo-re-cinq-0",
        owner: "re-cinq",
        name: "repo-re-cinq-0",
      },
    ]);
  });

  it("returns no repos and does not fall back to GITHUB_APP_INSTALLATION_ID on a single-org install when every recorded installation is suspended", async () => {
    const installations = new InMemoryGithubInstallations(
      () => new Date("2026-11-21T00:00:00.000Z"),
    );

    await installations.upsert({
      installationId: "82222222",
      accountLogin: "re-cinq",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: new Date("2026-11-20T00:00:00.000Z"),
    });
    const previousOrgs = process.env.GITHUB_ORGS;

    delete process.env.GITHUB_ORGS;
    listReposAccessibleToInstallation.mockReset();

    try {
      expect({
        repos: await getInstallationRepos(installations),
        calls: listReposAccessibleToInstallation.mock.calls,
      }).toEqual({ repos: [], calls: [] });
    } finally {
      restoreGithubOrgs(previousOrgs);
    }
  });

  it("falls back to GITHUB_APP_INSTALLATION_ID with no recorded installation when GITHUB_ORGS holds only commas and spaces, and returns no repos once it names an organization", async () => {
    const previousOrgs = process.env.GITHUB_ORGS;
    const listed: Record<string, number> = {};

    try {
      for (const orgs of [" , ,", "acme-corp"]) {
        process.env.GITHUB_ORGS = orgs;
        listReposAccessibleToInstallation.mockReset().mockResolvedValueOnce({
          data: { repositories: repositories(1, "re-cinq") },
        });
        listed[orgs] = (await getInstallationRepos()).length;
      }
    } finally {
      restoreGithubOrgs(previousOrgs);
    }

    expect(listed).toEqual({ " , ,": 1, "acme-corp": 0 });
  });

  it("carries archived true for the archived repository and archived false for the live one", async () => {
    listReposAccessibleToInstallation.mockReset().mockResolvedValueOnce({
      data: {
        repositories: [
          {
            full_name: "re-cinq/old",
            owner: { login: "re-cinq" },
            name: "old",
            archived: true,
          },
          {
            full_name: "re-cinq/live",
            owner: { login: "re-cinq" },
            name: "live",
            archived: false,
          },
        ],
      },
    });

    expect(await getInstallationRepos()).toEqual([
      {
        full_name: "re-cinq/old",
        owner: "re-cinq",
        name: "old",
        archived: true,
      },
      {
        full_name: "re-cinq/live",
        owner: "re-cinq",
        name: "live",
        archived: false,
      },
    ]);
  });

  it("keeps internal for GitHub's visibility and reads private true as private and private false as public when it sends none", async () => {
    const listed = (name: string, extra: Record<string, unknown>) => ({
      full_name: `re-cinq/${name}`,
      owner: { login: "re-cinq" },
      name,
      ...extra,
    });

    listReposAccessibleToInstallation.mockReset().mockResolvedValueOnce({
      data: {
        repositories: [
          listed("intranet", { visibility: "internal", private: true }),
          listed("vault", { private: true }),
          listed("website", { private: false }),
        ],
      },
    });

    expect(await getInstallationRepos()).toEqual([
      {
        full_name: "re-cinq/intranet",
        owner: "re-cinq",
        name: "intranet",
        visibility: "internal",
      },
      {
        full_name: "re-cinq/vault",
        owner: "re-cinq",
        name: "vault",
        visibility: "private",
      },
      {
        full_name: "re-cinq/website",
        owner: "re-cinq",
        name: "website",
        visibility: "public",
      },
    ]);
  });
});

function restoreGithubOrgs(previousOrgs: string | undefined): void {
  if (previousOrgs === undefined) {
    delete process.env.GITHUB_ORGS;

    return;
  }
  process.env.GITHUB_ORGS = previousOrgs;
}
