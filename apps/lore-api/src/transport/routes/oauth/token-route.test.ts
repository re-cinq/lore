import { describe, it, expect } from "vitest";
import {
  codeFields,
  harness,
  HOUR_MS,
  RESOURCE,
  refreshFields,
  signedInCode,
  tokenRequest,
  tokensOf,
} from "./oauth-test-harness.js";

describe("the token endpoint, for a one-time code", () => {
  it("trades the code and its PKCE verifier for an hour's access token for the gateway and a refresh token, never cached", async () => {
    const { server, grants } = harness();
    const res = await tokenRequest(
      server,
      codeFields(await signedInCode(server)),
    );
    const body = res.json();

    expect({
      status: res.statusCode,
      cache: res.headers["cache-control"],
      type: body.token_type,
      expiresIn: body.expires_in,
      scope: body.scope,
      refresh: typeof body.refresh_token,
      holder: grants.holder(body.access_token),
    }).toEqual({
      status: 200,
      cache: "no-store",
      type: "Bearer",
      expiresIn: 3600,
      scope: "offline_access",
      refresh: "string",
      holder: { login: "gedaiu", audience: RESOURCE },
    });
  });

  it("trades a code once", async () => {
    const { server } = harness();
    const code = await signedInCode(server);

    await tokenRequest(server, codeFields(code));
    const again = await tokenRequest(server, codeFields(code));

    expect([again.statusCode, again.json().error]).toEqual([
      400,
      "invalid_grant",
    ]);
  });

  it.each([
    ["another verifier", { code_verifier: "x".repeat(43) }],
    ["another client", { client_id: "client-2" }],
    ["another redirect", { redirect_uri: "http://localhost:4444/callback" }],
  ])(
    "refuses a code with %s, and the code is spent",
    async (_label, overrides) => {
      const { server } = harness();
      const code = await signedInCode(server);
      const wrong = await tokenRequest(server, codeFields(code, overrides));
      const right = await tokenRequest(server, codeFields(code));

      expect([wrong.json().error, right.json().error]).toEqual([
        "invalid_grant",
        "invalid_grant",
      ]);
    },
  );

  it("refuses a code approved for a gateway address the install no longer has", async () => {
    const { server, settings } = harness();
    const code = await signedInCode(server);

    settings.resource = "https://moved.example.com/mcp";
    const res = await tokenRequest(
      server,
      codeFields(code, { resource: undefined }),
    );

    expect({ status: res.statusCode, error: res.json().error }).toEqual({
      status: 400,
      error: "invalid_target",
    });
  });

  it("refuses a code more than a minute after it was issued", async () => {
    const { server, advance } = harness();
    const code = await signedInCode(server);

    advance(61_000);
    const res = await tokenRequest(server, codeFields(code));

    expect([res.statusCode, res.json().error]).toEqual([400, "invalid_grant"]);
  });

  it.each([
    [
      "an unregistered client",
      { client_id: "client-9" },
      401,
      "invalid_client",
    ],
    [
      "another resource",
      { resource: "https://other.example.com/mcp" },
      400,
      "invalid_target",
    ],
    ["no verifier", { code_verifier: undefined }, 400, "invalid_request"],
    [
      "another grant type",
      { grant_type: "password" },
      400,
      "unsupported_grant_type",
    ],
  ])("answers %s with %i %s", async (_label, overrides, status, error) => {
    const { server } = harness();
    const res = await tokenRequest(
      server,
      codeFields(await signedInCode(server), overrides),
    );

    expect([res.statusCode, res.json().error]).toEqual([status, error]);
  });
});

describe("the token endpoint, for a refresh token", () => {
  it("replaces both tokens, and the access token it replaced stops working", async () => {
    const { server, grants } = harness();
    const first = await tokensOf(server);
    const res = await tokenRequest(server, refreshFields(first.refresh_token));
    const next = res.json();

    expect({
      status: res.statusCode,
      newRefresh: next.refresh_token !== first.refresh_token,
      old: grants.holder(first.access_token),
      current: grants.holder(next.access_token)?.login,
    }).toEqual({
      status: 200,
      newRefresh: true,
      old: undefined,
      current: "gedaiu",
    });
  });

  it("ends the whole grant when a refresh token is used a second time", async () => {
    const { server, grants } = harness();
    const first = await tokensOf(server);
    const next = (
      await tokenRequest(server, refreshFields(first.refresh_token))
    ).json();
    const reused = await tokenRequest(
      server,
      refreshFields(first.refresh_token),
    );
    const latest = await tokenRequest(
      server,
      refreshFields(next.refresh_token),
    );

    expect({
      reused: reused.json().error,
      latest: latest.json().error,
      access: grants.holder(next.access_token),
    }).toEqual({
      reused: "invalid_grant",
      latest: "invalid_grant",
      access: undefined,
    });
  });

  it("lets an access token lapse after an hour and refreshes it until the sign-in's session length is over", async () => {
    const { server, grants, advance } = harness();
    const first = await tokensOf(server);

    advance(HOUR_MS);
    const lapsed = grants.holder(first.access_token);
    const renewed = await tokenRequest(
      server,
      refreshFields(first.refresh_token),
    );

    advance(7 * HOUR_MS);
    const ended = await tokenRequest(
      server,
      refreshFields(renewed.json().refresh_token),
    );

    expect([lapsed, renewed.statusCode, ended.json().error]).toEqual([
      undefined,
      200,
      "invalid_grant",
    ]);
  });

  it("refuses a refresh token presented by another client", async () => {
    const { server } = harness();
    const first = await tokensOf(server);
    const res = await tokenRequest(server, {
      ...refreshFields(first.refresh_token),
      client_id: "client-2",
    });

    expect(res.json().error).toBe("invalid_grant");
  });
});
