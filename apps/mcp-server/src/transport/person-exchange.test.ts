import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { callerCheck } from "./caller-check.js";
import { personExchange, personExchangeFor } from "./person-exchange.js";

const GATEWAY_TOKEN = "the-gateway-own-token";

interface Seen {
  authorization?: string;
  form: URLSearchParams;
}

let api: Server | undefined;

afterEach(async () => {
  const running = api;

  api = undefined;
  await new Promise((resolve) =>
    running ? running.close(() => resolve(undefined)) : resolve(undefined),
  );
});

async function fakeApi(
  expiresIn = 900,
): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];

  api = createServer((req, res) => {
    let body = "";

    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      const form = new URLSearchParams(body);

      seen.push({ authorization: req.headers.authorization, form });
      const ok = form.get("subject_token") === "person-token";

      res.writeHead(ok ? 200 : 400, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          ok
            ? {
                access_token: `lore-token-${seen.length}`,
                expires_in: expiresIn,
              }
            : { error: "invalid_grant" },
        ),
      );
    });
  });
  await new Promise((resolve) =>
    api?.listen(0, "127.0.0.1", () => resolve(undefined)),
  );

  return {
    url: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
    seen,
  };
}

describe("a person's token at the gateway", () => {
  it("is exchanged at lore-api's token endpoint with the gateway's own token, as an RFC 8693 access-token exchange", async () => {
    const { url, seen } = await fakeApi();
    const exchanged = await personExchange({
      apiUrl: url,
      gatewayToken: GATEWAY_TOKEN,
    })("person-token");

    expect({
      exchanged,
      authorization: seen[0].authorization,
      grant: seen[0].form.get("grant_type"),
      type: seen[0].form.get("subject_token_type"),
    }).toEqual({
      exchanged: "lore-token-1",
      authorization: `Bearer ${GATEWAY_TOKEN}`,
      grant: "urn:ietf:params:oauth:grant-type:token-exchange",
      type: "urn:ietf:params:oauth:token-type:access_token",
    });
  });

  it("gives up on an exchange lore-api does not answer, with a time limit on the call", async () => {
    const signals: unknown[] = [];
    const exchange = personExchange({
      apiUrl: "http://127.0.0.1:9",
      gatewayToken: GATEWAY_TOKEN,
      fetch: (async (_url: unknown, init?: RequestInit) => {
        signals.push(init?.signal);
        throw new DOMException("timed out", "TimeoutError");
      }) as typeof fetch,
    });

    await expect(exchange("person-token")).rejects.toThrow("timed out");
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });

  it("keeps the exchanged token for its life less a minute, then exchanges again", async () => {
    const { url, seen } = await fakeApi(900);
    let clock = 0;
    const exchange = personExchange({
      apiUrl: url,
      gatewayToken: GATEWAY_TOKEN,
      now: () => clock,
    });
    const first = await exchange("person-token");

    clock = 839_000;
    const kept = await exchange("person-token");

    clock = 840_000;
    const renewed = await exchange("person-token");

    expect([first, kept, renewed, seen.length]).toEqual([
      "lore-token-1",
      "lore-token-1",
      "lore-token-2",
      2,
    ]);
  });

  it("admits a person whose token lore-api exchanges and forwards the exchanged token, and refuses one it does not", async () => {
    const { url } = await fakeApi();
    const check = callerCheck(
      undefined,
      "static-token",
      personExchange({ apiUrl: url, gatewayToken: GATEWAY_TOKEN }),
    );
    const asked = (bearer: string) =>
      check({ headers: { authorization: `Bearer ${bearer}` } } as never);

    expect([await asked("person-token"), await asked("someone-else")]).toEqual([
      { caller: "person", bearer: "lore-token-1" },
      { refused: "Unauthorized" },
    ]);
  });

  it("refuses a person when lore-api cannot be reached", async () => {
    const check = callerCheck(
      undefined,
      "static-token",
      personExchange({
        apiUrl: "http://127.0.0.1:9",
        gatewayToken: GATEWAY_TOKEN,
      }),
    );

    expect(
      await check({
        headers: { authorization: "Bearer person-token" },
      } as never),
    ).toEqual({ refused: "Unauthorized" });
  });

  it("refuses to start a gateway that offers sign-in without LORE_API_URL and LORE_GATEWAY_TOKEN, and needs neither without sign-in", () => {
    const signIn = {
      resource: "https://lore-mcp.example.com/mcp",
      issuer: "https://lore-api.example.com",
    };

    expect(() =>
      personExchangeFor(signIn, { LORE_API_URL: "http://lore-api" }),
    ).toThrow(/LORE_GATEWAY_TOKEN/);
    expect(personExchangeFor(undefined, {})).toBeUndefined();
  });
});
