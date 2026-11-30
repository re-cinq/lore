import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { connectedOrgs, makerStillMember } from "./maker-membership.js";

const APP_PRIVATE_KEY = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;

function transactionalPool(installationRows: unknown[] = []) {
  const statements: string[] = [];
  const run = async (sql: string) => {
    statements.push(sql.trim());

    return sql.includes("github_installations")
      ? { rows: installationRows }
      : { rows: [] };
  };
  const client = { query: vi.fn(run), release: vi.fn() };

  return {
    statements,
    pool: {
      query: vi.fn(run),
      connect: vi.fn(async () => client),
    } as unknown as Pool,
  };
}

const staleMaker = {
  githubId: 7,
  login: "dana",
  answeredAt: new Date(0),
};

const STALE_NOW = 6 * 60_000;

describe("makerStillMember with several connected organizations", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("asks about the person when only GITHUB_ORGS is set and revokes them when no connected organization lists them", async () => {
    vi.stubEnv("GITHUB_ORG", "");
    vi.stubEnv("GITHUB_ORGS", "acme,globex");
    const { pool, statements } = transactionalPool();
    const isMember = vi.fn(async () => false);

    const stillMember = await makerStillMember(
      pool,
      staleMaker,
      isMember,
      STALE_NOW,
    );

    expect(stillMember).toBe(false);
    expect(isMember).toHaveBeenCalledWith("dana");
    expect(statements.some((sql) => sql.includes("revoked_at"))).toBe(true);
  });

  it("revokes the person once the only connected organization's installation is recorded as suspended, without counting them a member", async () => {
    vi.stubEnv("GITHUB_ORG", "");
    vi.stubEnv("GITHUB_ORGS", "acme");
    const { pool, statements } = transactionalPool([
      installationRow("11", "acme", new Date("2026-11-01T00:00:00Z")),
    ]);

    const stillMember = await makerStillMember(
      pool,
      staleMaker,
      undefined,
      STALE_NOW,
    );

    expect({
      stillMember,
      revoked: statements.some((sql) => sql.includes("revoked_at")),
      stamped: statements.some((sql) => sql.includes("membership_checked_at")),
    }).toEqual({ stillMember: false, revoked: true, stamped: false });
  });

  it("authenticates each organization's App membership check with that organization's recorded installation token without GITHUB_APP_INSTALLATION_ID", async () => {
    stubMultiOrgAppEnv("");
    const { pool, statements } = transactionalPool([
      installationRow("101", "acme", null),
      installationRow("202", "globex", null),
    ]);
    const membershipCalls: Array<{ path: string; auth: string }> = [];

    vi.stubGlobal("fetch", appMembershipFetchStub(membershipCalls));

    const stillMember = await makerStillMember(
      pool,
      staleMaker,
      undefined,
      STALE_NOW,
    );

    expect({
      stillMember,
      stamped: statements.some((sql) => sql.includes("membership_checked_at")),
      revoked: statements.some((sql) => sql.includes("revoked_at")),
      membershipCalls,
    }).toEqual({
      stillMember: true,
      stamped: true,
      revoked: false,
      membershipCalls: [
        { path: "/orgs/acme/memberships/dana", auth: "token ghs_inst_101" },
        { path: "/orgs/globex/memberships/dana", auth: "token ghs_inst_202" },
      ],
    });
  });

  it("does not fall back to GITHUB_APP_INSTALLATION_ID when GITHUB_ORGS names multiple organizations and no installations are recorded", async () => {
    stubMultiOrgAppEnv("999");
    const { pool, statements } = transactionalPool([]);
    const fetchStub = vi.fn();

    vi.stubGlobal("fetch", fetchStub);

    const stillMember = await makerStillMember(
      pool,
      staleMaker,
      undefined,
      STALE_NOW,
    );

    expect({
      stillMember,
      revoked: statements.some((sql) => sql.includes("revoked_at")),
      fetchCalls: fetchStub.mock.calls.length,
    }).toEqual({ stillMember: false, revoked: true, fetchCalls: 0 });
  });

  it("finds the recorded globex installation for a GITHUB_ORGS entry written Globex and asks GitHub about that organization", async () => {
    stubMultiOrgAppEnv("");
    vi.stubEnv("GITHUB_ORG", "");
    vi.stubEnv("GITHUB_ORGS", "Globex");
    const { pool, statements } = transactionalPool([
      installationRow("202", "globex", null),
    ]);
    const membershipCalls: Array<{ path: string; auth: string }> = [];

    vi.stubGlobal("fetch", appMembershipFetchStub(membershipCalls));

    const stillMember = await makerStillMember(
      pool,
      staleMaker,
      undefined,
      STALE_NOW,
    );

    expect({
      stillMember,
      revoked: statements.some((sql) => sql.includes("revoked_at")),
      membershipCalls,
    }).toEqual({
      stillMember: true,
      revoked: false,
      membershipCalls: [
        { path: "/orgs/globex/memberships/dana", auth: "token ghs_inst_202" },
      ],
    });
  });

  it("treats a GITHUB_ORGS that repeats one organization as a single organization and asks it once through GITHUB_APP_INSTALLATION_ID when no installation is recorded", async () => {
    stubMultiOrgAppEnv("999");
    vi.stubEnv("GITHUB_ORG", "");
    vi.stubEnv("GITHUB_ORGS", "Globex, globex");
    const { pool } = transactionalPool([]);
    const membershipCalls: Array<{ path: string; auth: string }> = [];

    vi.stubGlobal("fetch", appMembershipFetchStub(membershipCalls));

    const stillMember = await makerStillMember(
      pool,
      staleMaker,
      undefined,
      STALE_NOW,
    );

    expect({ stillMember, membershipCalls }).toEqual({
      stillMember: true,
      membershipCalls: [
        { path: "/orgs/globex/memberships/dana", auth: "token ghs_inst_999" },
      ],
    });
  });
});

describe("connectedOrgs", () => {
  it("returns lower-cased logins once each for a mixed-case GITHUB_ORGS with a repeat, and falls back to GITHUB_ORG for a list of only commas and spaces", () => {
    expect(
      [
        { GITHUB_ORGS: "Acme, acme ,Globex" },
        { GITHUB_ORGS: " , ,", GITHUB_ORG: "Acme" },
        { GITHUB_ORGS: "   ", GITHUB_ORG: "Acme" },
        { GITHUB_ORGS: " , ," },
      ].map((env) => connectedOrgs(env)),
    ).toEqual([["acme", "globex"], ["acme"], ["acme"], []]);
  });
});

function installationRow(id: string, login: string, suspendedAt: Date | null) {
  return {
    installation_id: id,
    account_login: login,
    account_type: "Organization",
    repository_selection: "all",
    suspended_at: suspendedAt,
    installed_at: new Date("2026-01-01T00:00:00Z"),
    updated_at: new Date("2026-11-01T00:00:00Z"),
  };
}

function stubMultiOrgAppEnv(installationId: string): void {
  vi.stubEnv("GITHUB_ORG", "acme");
  vi.stubEnv("GITHUB_ORGS", "acme,globex");
  vi.stubEnv("GITHUB_APP_ID", "999");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", APP_PRIVATE_KEY);
  vi.stubEnv("GITHUB_APP_INSTALLATION_ID", installationId);
  vi.stubEnv("GITHUB_TOKEN", "");
}

function appMembershipFetchStub(
  membershipCalls: Array<{ path: string; auth: string }>,
) {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
      url.pathname,
    );

    if (tokenMatch) {
      return Response.json({
        token: `ghs_inst_${tokenMatch[1]}`,
        expires_at: "2099-01-01T00:00:00Z",
      });
    }
    membershipCalls.push({
      path: url.pathname,
      auth: new Headers(init?.headers).get("authorization") ?? "",
    });

    return url.pathname === "/orgs/globex/memberships/dana"
      ? Response.json({ state: "active", role: "member" })
      : Response.json({ message: "Not Found" }, { status: 404 });
  };
}
