import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { describe, expect, it } from "vitest";
import { MembershipPermissionRefused } from "../../../outbound/github-user-client.js";
import { callbackRoute } from "./callback.js";
import { CONFIG, serve, testDeps } from "./auth-test-server.js";

const RETURN = "http://localhost:3000/auth/callback";
const MULTI = { ...CONFIG, org: undefined, orgs: ["acme", "globex"] };

async function signIn(deps: ReturnType<typeof testDeps>) {
  const state = await deps.handoffs.put("state", {
    returnUrl: RETURN,
    grant: null,
  });
  const res = await serve([callbackRoute(deps)]).inject(
    `/api/auth/callback?code=gh-code&state=${state}`,
  );
  const location = res.headers.location
    ? new URL(res.headers.location as string)
    : null;

  return {
    status: res.statusCode,
    authError: location?.searchParams.get("auth_error") ?? null,
    code: location?.searchParams.get("code") ?? null,
  };
}

describe("GET /api/auth/callback with several connected organizations", () => {
  it("admits a member of either connected organization with a redeem code and install session scopes when orgs names acme and globex", async () => {
    const config = { ...CONFIG, org: "acme", orgs: ["acme", "globex"] };
    const acmeDeps = testDeps({
      config,
      github: {
        fetchViewer: async () => ({
          id: 101,
          login: "ada",
          name: "Ada",
          avatar_url: "https://a/ada",
        }),
        fetchOrgRole: async (_token, org) => (org === "acme" ? "member" : null),
        fetchUserRepos: async () => [
          { full_name: "acme/app", owner: { login: "acme" } },
        ],
      },
    });
    const globexDeps = testDeps({
      config,
      github: {
        fetchViewer: async () => ({
          id: 202,
          login: "bob",
          name: "Bob",
          avatar_url: "https://a/bob",
        }),
        fetchOrgRole: async (_token, org) =>
          org === "globex" ? "member" : null,
        fetchUserRepos: async () => [
          { full_name: "globex/api", owner: { login: "globex" } },
        ],
      },
    });
    const acmeOutcome = await signIn(acmeDeps);
    const globexOutcome = await signIn(globexDeps);
    const acmeRedeem = await acmeDeps.handoffs.take(
      acmeOutcome.code ?? "",
      "redeem",
    );
    const globexRedeem = await globexDeps.handoffs.take(
      globexOutcome.code ?? "",
      "redeem",
    );

    expect({
      acme: {
        status: acmeOutcome.status,
        authError: acmeOutcome.authError,
        grant: acmeRedeem?.grant,
      },
      globex: {
        status: globexOutcome.status,
        authError: globexOutcome.authError,
        grant: globexRedeem?.grant,
      },
    }).toEqual({
      acme: {
        status: 302,
        authError: null,
        grant: {
          githubId: 101,
          login: "ada",
          name: "Ada",
          avatarUrl: "https://a/ada",
          scopes: ["admin"],
          repos: ["acme/app"],
          repoIds: [],
        },
      },
      globex: {
        status: 302,
        authError: null,
        grant: {
          githubId: 202,
          login: "bob",
          name: "Bob",
          avatarUrl: "https://a/bob",
          scopes: ["admin"],
          repos: ["globex/api"],
          repoIds: [],
        },
      },
    });
  });

  it("sends a person in none of the connected organizations back with auth_error=not_in_org and no redeem code, after asking each", async () => {
    const asked: string[] = [];
    const outcome = await signIn(
      testDeps({
        config: MULTI,
        github: {
          fetchOrgRole: async (_token, org) => {
            asked.push(org);

            return null;
          },
        },
      }),
    );

    expect({ ...outcome, asked }).toEqual({
      status: 302,
      authError: "not_in_org",
      code: null,
      asked: ["acme", "globex"],
    });
  });

  it("sends a person back with auth_error=install_fault and no redeem code when one organization refuses the question and the other does not list them", async () => {
    const outcome = await signIn(
      testDeps({
        config: MULTI,
        github: {
          fetchOrgRole: async (_token, org) => {
            if (org === "acme") {
              throw new MembershipPermissionRefused(org);
            }

            return null;
          },
        },
      }),
    );

    expect(outcome).toEqual({
      status: 302,
      authError: "install_fault",
      code: null,
    });
  });

  it("issues no redeem code when GitHub fails the membership question for a later organization after the first does not list the person", async () => {
    const outcome = await signIn(
      testDeps({
        config: MULTI,
        github: {
          fetchOrgRole: async (_token, org) => {
            enforceTrue(org !== "globex", Error, "GitHub timed out");

            return null;
          },
        },
      }),
    );

    expect({ status: outcome.status >= 500, code: outcome.code }).toEqual({
      status: true,
      code: null,
    });
  });
});
