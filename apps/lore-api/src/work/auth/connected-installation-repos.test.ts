import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { connectedInstallationRepos } from "./connected-installation-repos.js";

function installationRow(id: string, login: string) {
  return {
    installation_id: id,
    account_login: login,
    account_type: "Organization",
    repository_selection: "all",
    suspended_at: null as Date | null,
    installed_at: new Date("2026-01-01T00:00:00Z"),
    updated_at: new Date("2026-01-01T00:00:00Z"),
  };
}

function suspendedInstallationRow(id: string, login: string) {
  return {
    ...installationRow(id, login),
    suspended_at: new Date("2026-11-01T00:00:00Z"),
  };
}

function poolWith(rows: unknown[]): Pool {
  return { query: vi.fn(async () => ({ rows })) } as unknown as Pool;
}

const repo = (fullName: string) => ({
  full_name: fullName,
  owner: { login: fullName.split("/")[0] as string },
});

describe("connectedInstallationRepos refusals", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("adds no repository from a suspended installation or from an installation on an organization outside GITHUB_ORGS", async () => {
    vi.stubEnv("GITHUB_ORGS", "acme,globex");
    vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "");
    const pool = poolWith([
      installationRow("1", "acme"),
      suspendedInstallationRow("2", "globex"),
      installationRow("3", "stranger"),
    ]);
    const byInstallation: Record<string, ReturnType<typeof repo>[]> = {
      "1": [repo("acme/a")],
      "2": [repo("globex/b")],
      "3": [repo("stranger/c")],
    };
    const fetchRepos = vi.fn(
      async (_token: string, id: string) => byInstallation[id] ?? [],
    );

    const repos = await connectedInstallationRepos(pool, "ghu_x", fetchRepos);

    expect({
      repos: repos.map((r) => r.full_name),
      asked: fetchRepos.mock.calls.map((call) => call[1]),
    }).toEqual({ repos: ["acme/a"], asked: ["1"] });
  });

  it("refuses with no partial list when one active connected installation answers 500", async () => {
    vi.stubEnv("GITHUB_ORGS", "acme,globex");
    const pool = poolWith([
      installationRow("1", "acme"),
      installationRow("2", "globex"),
    ]);
    const fetchRepos = vi.fn(async (_token: string, id: string) => {
      if (id === "2") {
        throw Object.assign(new Error("GitHub answered 500"), { status: 500 });
      }

      return [repo("acme/a")];
    });

    await expect(
      connectedInstallationRepos(pool, "ghu_x", fetchRepos),
    ).rejects.toThrow("GitHub answered 500");
  });

  it("refuses and asks GitHub nothing when no installation is recorded or configured", async () => {
    vi.stubEnv("GITHUB_ORGS", "acme");
    vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "");
    const fetchRepos = vi.fn(async () => [repo("acme/a")]);

    await expect(
      connectedInstallationRepos(poolWith([]), "ghu_x", fetchRepos),
    ).rejects.toThrow("github app installation not configured");
    expect(fetchRepos).not.toHaveBeenCalled();
  });

  it("refuses GITHUB_APP_INSTALLATION_ID fallback when GITHUB_ORGS names multiple organizations with no recorded rows, while keeping single-org fallback", async () => {
    vi.stubEnv("GITHUB_ORGS", "acme,globex");
    vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "999");
    const fetchRepos = vi.fn(async (_token: string, _id: string) => [
      repo("acme/a"),
    ]);

    await expect(
      connectedInstallationRepos(poolWith([]), "ghu_x", fetchRepos),
    ).rejects.toThrow("github app installation not configured");
    expect(fetchRepos).not.toHaveBeenCalled();

    vi.stubEnv("GITHUB_ORGS", "");
    vi.stubEnv("GITHUB_ORG", "acme");
    const singleOrgRepos = await connectedInstallationRepos(
      poolWith([]),
      "ghu_x",
      fetchRepos,
    );

    expect({
      repos: singleOrgRepos.map((entry) => entry.full_name),
      asked: fetchRepos.mock.calls.map((call) => call[1]),
    }).toEqual({ repos: ["acme/a"], asked: ["999"] });
  });

  it("asks only the GITHUB_ORG organization's installation when GITHUB_ORGS holds only commas and spaces and installations are recorded", async () => {
    vi.stubEnv("GITHUB_ORGS", " , ,");
    vi.stubEnv("GITHUB_ORG", "Acme");
    const pool = poolWith([
      installationRow("1", "acme"),
      installationRow("3", "stranger"),
    ]);
    const fetchRepos = vi.fn(async (_token: string, id: string) => [
      repo(id === "1" ? "acme/a" : "stranger/c"),
    ]);

    const repos = await connectedInstallationRepos(pool, "ghu_x", fetchRepos);

    expect({
      repos: repos.map((entry) => entry.full_name),
      asked: fetchRepos.mock.calls.map((call) => call[1]),
    }).toEqual({ repos: ["acme/a"], asked: ["1"] });
  });

  it("keeps the GITHUB_APP_INSTALLATION_ID fallback when GITHUB_ORGS repeats one organization and no installation is recorded", async () => {
    vi.stubEnv("GITHUB_ORGS", "Acme, acme");
    vi.stubEnv("GITHUB_ORG", "");
    vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "999");
    const fetchRepos = vi.fn(async (_token: string, _id: string) => [
      repo("acme/a"),
    ]);

    const repos = await connectedInstallationRepos(
      poolWith([]),
      "ghu_x",
      fetchRepos,
    );

    expect({
      repos: repos.map((entry) => entry.full_name),
      asked: fetchRepos.mock.calls.map((call) => call[1]),
    }).toEqual({ repos: ["acme/a"], asked: ["999"] });
  });

  it("reads at most a bounded number of installations at once and still returns every organization's repositories", async () => {
    const orgs = Array.from({ length: 12 }, (_, i) => `org${i}`);

    vi.stubEnv("GITHUB_ORGS", orgs.join(","));
    vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "");
    const pool = poolWith(
      orgs.map((org, i) => installationRow(String(i), org)),
    );
    let inFlight = 0;
    let peak = 0;
    const fetchRepos = vi.fn(async (_token: string, id: string) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise<void>((resolve) => setImmediate(resolve));
      inFlight -= 1;

      return [repo(`org${id}/r`)];
    });

    const repos = await connectedInstallationRepos(pool, "ghu_x", fetchRepos);

    expect({ count: repos.length, bounded: peak < orgs.length }).toEqual({
      count: orgs.length,
      bounded: true,
    });
  });
});
