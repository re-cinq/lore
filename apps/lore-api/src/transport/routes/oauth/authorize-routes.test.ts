import { describe, it, expect } from "vitest";
import { redirectMatches } from "../../../work/oauth/redirects.js";
import {
  answer,
  authorizeUrl,
  COOKIE,
  harness,
  openConsent,
  REDIRECT,
  returnFromGithub,
  signInThroughGithub,
} from "./oauth-test-harness.js";

describe("a client's sign-in through lore-api", () => {
  it("shows a consent page naming the client, its redirect and the install, that cannot be framed, and binds it to the browser", async () => {
    const { res, requestId } = await openConsent(harness().server);

    expect({
      status: res.statusCode,
      names: [
        "Claude &lt;Code&gt;",
        REDIRECT,
        "https://lore-api.example",
      ].every((text) => res.payload.includes(text)),
      framing: res.headers["x-frame-options"],
      csp: String(res.headers["content-security-policy"]).includes(
        "frame-ancestors 'none'",
      ),
      cookie: res.headers["set-cookie"],
    }).toEqual({
      status: 200,
      names: true,
      framing: "DENY",
      csp: true,
      cookie: `${COOKIE}=${requestId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600; Secure`,
    });
  });

  it("sends an approved sign-in to GitHub and the client a one-time code with its state, which only the token endpoint's handoff holds", async () => {
    const { server, deps } = harness();
    const { toGithub, githubReturn, toClient } =
      await signInThroughGithub(server);
    const back = new URL(toClient.headers.location as string);
    const code = back.searchParams.get("code") as string;

    expect({
      github: String(toGithub.headers.location).startsWith(
        "https://github.com/login/oauth/authorize?",
      ),
      returnPath: githubReturn.pathname,
      client: `${back.origin}${back.pathname}`,
      state: back.searchParams.get("state"),
      redeemable: await deps.handoffs.take(code, "redeem"),
      login: (await deps.handoffs.take(code, "oauth"))?.grant?.login,
    }).toEqual({
      github: true,
      returnPath: "/api/oauth/github-return",
      client: REDIRECT,
      state: "xyz",
      redeemable: null,
      login: "gedaiu",
    });
  });

  it("sends a person outside the organisation back to the client as access_denied with not_in_org and no code", async () => {
    const { toClient } = await signInThroughGithub(
      harness({ orgRole: null }).server,
    );
    const back = new URL(toClient.headers.location as string);

    expect(Object.fromEntries(back.searchParams)).toEqual({
      error: "access_denied",
      error_description: "not_in_org",
      state: "xyz",
    });
  });

  it("sends a declined consent back to the client as access_denied and never to GitHub", async () => {
    const { server } = harness();
    const { requestId, cookie } = await openConsent(server);
    const res = await answer(server, requestId, "deny", cookie);

    expect(res.headers.location).toBe(
      `${REDIRECT}?error=access_denied&state=xyz`,
    );
  });

  it.each([
    ["an unknown client", { client_id: "client-9" }],
    [
      "a redirect the client did not register",
      { redirect_uri: "http://localhost:5555/other" },
    ],
    ["no redirect", { redirect_uri: undefined }],
  ])("answers %s with a page and no redirect", async (_label, overrides) => {
    const { res } = await openConsent(
      harness().server,
      authorizeUrl(overrides),
    );

    expect({ status: res.statusCode, location: res.headers.location }).toEqual({
      status: 400,
      location: undefined,
    });
  });

  it.each([
    ["no PKCE challenge", { code_challenge: undefined }, "invalid_request"],
    [
      "the plain PKCE method",
      { code_challenge_method: "plain" },
      "invalid_request",
    ],
    [
      "another resource",
      { resource: "https://other.example.com/mcp" },
      "invalid_target",
    ],
    [
      "a response type other than code",
      { response_type: "token" },
      "unsupported_response_type",
    ],
  ])("sends %s back to the client as %s", async (_label, overrides, error) => {
    const { res } = await openConsent(
      harness().server,
      authorizeUrl(overrides),
    );

    expect(res.headers.location).toBe(`${REDIRECT}?error=${error}&state=xyz`);
  });

  it("refuses an approval posted without the browser's cookie, as another site's form would be, and sends nobody to GitHub", async () => {
    const { server } = harness();
    const { requestId } = await openConsent(server);
    const res = await answer(server, requestId, "approve");

    expect({ status: res.statusCode, location: res.headers.location }).toEqual({
      status: 400,
      location: undefined,
    });
  });

  it("refuses GitHub's return in a browser that did not see the consent page", async () => {
    const { server } = harness();
    const { githubReturn } = await signInThroughGithub(server);
    const res = await server.inject(
      `${githubReturn.pathname}${githubReturn.search}`,
    );

    expect(res.statusCode).toBe(400);
  });

  it("refuses a sign-in that GitHub returned for another request, and hands the client no code", async () => {
    const { server } = harness();
    const mine = await openConsent(server);
    const other = await returnFromGithub(server);

    await answer(server, mine.requestId, "approve", mine.cookie);
    const code = other.githubReturn.searchParams.get("code");
    const res = await server.inject({
      url: `/api/oauth/github-return?request=${mine.requestId}&code=${code}`,
      headers: { cookie: mine.cookie },
    });

    expect({ status: res.statusCode, location: res.headers.location }).toEqual({
      status: 400,
      location: undefined,
    });
  });

  it("answers 400 and no page of the server's own fault when a parameter comes twice", async () => {
    const { server } = harness();
    const res = await server.inject(`${authorizeUrl()}&client_id=client-2`);

    expect(res.statusCode).toBe(400);
  });

  it("answers 404 where the gateway's public address is not set", async () => {
    const { res } = await openConsent(harness({ offered: false }).server);

    expect(res.statusCode).toBe(404);
  });
});

describe("redirectMatches", () => {
  it.each([
    [
      ["http://localhost:4444/callback"],
      "http://localhost:5555/callback",
      true,
    ],
    [["http://localhost/callback"], "http://localhost:5555/callback", true],
    [
      ["http://127.0.0.1:4444/callback"],
      "http://localhost:4444/callback",
      false,
    ],
    [
      ["https://claude.ai/api/mcp/auth_callback"],
      "https://claude.ai/api/mcp/auth_callback",
      true,
    ],
    [
      ["https://claude.ai/api/mcp/auth_callback"],
      "https://claude.ai/api/mcp/auth_callback?x=1",
      false,
    ],
  ])("matches %o against %s: %s", (registered, requested, matches) => {
    expect(redirectMatches(registered, requested)).toBe(matches);
  });
});
