import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyGatewayToken } from "./gateway-token.js";

const KEY = generateKeyPairSync("ed25519");
const FLOOR = "http://floor.unit.test";
const FAR_FUTURE_EXP = 4_102_444_800;

describe("verifyGatewayToken signature", () => {
  it("refuses a token whose alg is not EdDSA with signature", async () => {
    const result = await verifyGatewayToken(jwt({ alg: "HS256", kid: "k1" }), {
      floorApiUrl: FLOOR,
      fetch: fetchKeys(),
    });

    expect(result).toEqual({ ok: false, reason: "signature" });
  });
});

describe("verifyGatewayToken claims", () => {
  it("refuses a validly signed token lacking required claims with claims", async () => {
    const result = await verifyGatewayToken(jwt({ alg: "EdDSA", kid: "k1" }), {
      floorApiUrl: FLOOR,
      fetch: fetchKeys(),
    });

    expect(result).toEqual({ ok: false, reason: "claims" });
  });
});

describe("verifyGatewayToken refusals of malformed input", () => {
  it("refuses a validly signed token with a fourth segment appended with signature", async () => {
    const result = await verifyGatewayToken(
      `${signedClaims(fullClaims())}.extra`,
      { floorApiUrl: FLOOR, fetch: fetchKeys() },
    );

    expect(result).toEqual({ ok: false, reason: "signature" });
  });

  it("refuses a validly signed token whose required claims have the wrong type with claims", async () => {
    const doFetch = fetchKeys();
    const verifyWith = (claims: object) =>
      verifyGatewayToken(signedClaims(claims), {
        floorApiUrl: FLOOR,
        fetch: doFetch,
      });

    const results = {
      numericSub: await verifyWith({ ...fullClaims(), sub: 42 }),
      stringExp: await verifyWith({ ...fullClaims(), exp: "9999999999" }),
      arrayScope: await verifyWith({ ...fullClaims(), scope: ["a"] }),
    };

    expect(results).toEqual({
      numericSub: { ok: false, reason: "claims" },
      stringExp: { ok: false, reason: "claims" },
      arrayScope: { ok: false, reason: "claims" },
    });
  });
});

describe("verifyGatewayToken refusals when the floor's key set fails", () => {
  it("refuses a valid token with keys_unavailable when the key set is not JSON, has no keys or the fetch rejects", async () => {
    const token = signedClaims(fullClaims());
    const verifyWith = (doFetch: typeof fetch) =>
      verifyGatewayToken(token, { floorApiUrl: FLOOR, fetch: doFetch });

    const results = {
      htmlBody: await verifyWith(
        answering(async () => new Response("<html>", { status: 200 })),
      ),
      noKeys: await verifyWith(
        answering(async () => Response.json({ keys: "k1" })),
      ),
      rejected: await verifyWith(
        answering(async () => Promise.reject(new Error("ECONNREFUSED"))),
      ),
    };

    expect(results).toEqual({
      htmlBody: { ok: false, reason: "keys_unavailable" },
      noKeys: { ok: false, reason: "keys_unavailable" },
      rejected: { ok: false, reason: "keys_unavailable" },
    });
  });

  it("refuses a valid token with signature when the floor's key of that kid is unusable", async () => {
    const result = await verifyGatewayToken(signedClaims(fullClaims()), {
      floorApiUrl: FLOOR,
      fetch: answering(async () =>
        Response.json({ keys: [{ kty: "oct", k: "c2VjcmV0", kid: "k1" }] }),
      ),
    });

    expect(result).toEqual({ ok: false, reason: "signature" });
  });
});

function jwt(header: object): string {
  const input = `${b64(header)}.${b64({ sub: "s" })}`;

  return `${input}.${sign(null, Buffer.from(input), KEY.privateKey).toString("base64url")}`;
}

function signedClaims(claims: object): string {
  const input = `${b64({ alg: "EdDSA", kid: "k1" })}.${b64(claims)}`;

  return `${input}.${sign(null, Buffer.from(input), KEY.privateKey).toString("base64url")}`;
}

function b64(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function fetchKeys(): typeof fetch {
  const jwk = { ...KEY.publicKey.export({ format: "jwk" }), kid: "k1" };

  return (async () => Response.json({ keys: [jwk] })) as typeof fetch;
}

function fullClaims(): Record<string, unknown> {
  return {
    iss: FLOOR,
    aud: "lore",
    sub: "visit-1",
    run: "run-1",
    repo: "github.com/re-cinq/lore",
    scope: "context:read",
    exp: FAR_FUTURE_EXP,
  };
}

function answering(body: () => Promise<Response>): typeof fetch {
  return (async () => body()) as typeof fetch;
}
