import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  harness,
  refreshFields,
  tokenRequest,
  tokensOf,
  type Server,
} from "./oauth-test-harness.js";

const GATEWAY_TOKEN = "the-gateway-own-token";

beforeEach(() => {
  vi.stubEnv("LORE_GATEWAY_TOKEN", GATEWAY_TOKEN);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function exchange(
  server: Server,
  subjectToken: string,
  bearer = GATEWAY_TOKEN,
) {
  return tokenRequest(
    server,
    {
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: subjectToken,
      subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
    },
    { authorization: `Bearer ${bearer}` },
  );
}

describe("the gateway's token exchange", () => {
  it("trades a person's access token, with the gateway's own token, for a 15-minute lore-api token of the same person", async () => {
    const { server, grants } = harness();
    const tokens = await tokensOf(server);
    const res = await exchange(server, tokens.access_token);
    const body = res.json();

    expect({
      status: res.statusCode,
      type: body.issued_token_type,
      expiresIn: body.expires_in,
      refresh: body.refresh_token,
      person: grants.exchangedHolder(body.access_token),
      differs: body.access_token !== tokens.access_token,
    }).toEqual({
      status: 200,
      type: "urn:ietf:params:oauth:token-type:access_token",
      expiresIn: 900,
      refresh: undefined,
      person: "gedaiu",
      differs: true,
    });
  });

  it.each([
    ["no gateway token", "someone-else"],
    ["a person's own token", undefined],
  ])(
    "refuses the exchange with %s as 401 invalid_client",
    async (_label, bearer) => {
      const { server } = harness();
      const tokens = await tokensOf(server);
      const res = await exchange(
        server,
        tokens.access_token,
        bearer ?? tokens.access_token,
      );

      expect([res.statusCode, res.json().error]).toEqual([
        401,
        "invalid_client",
      ]);
    },
  );

  it("refuses a subject that is not a live token for the gateway's address", async () => {
    const { server } = harness();
    const res = await exchange(server, "lore_not-a-token");

    expect([res.statusCode, res.json().error]).toEqual([400, "invalid_grant"]);
  });

  it("lets an exchanged token stop working once a refresh replaces its subject", async () => {
    const { server, grants } = harness();
    const tokens = await tokensOf(server);
    const exchanged = (await exchange(server, tokens.access_token)).json();

    await tokenRequest(server, refreshFields(tokens.refresh_token));

    expect(grants.exchangedHolder(exchanged.access_token)).toBeUndefined();
  });
});
