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
