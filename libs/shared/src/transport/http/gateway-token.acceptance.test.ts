import {
  createHmac,
  createSign,
  generateKeyPairSync,
  sign as cryptoSign,
  type KeyObject,
} from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type GatewayTokenRefusalReason =
  | "signature"
  | "issuer"
  | "audience"
  | "expired"
  | "claims"
  | "visit_ended"
  | "keys_unavailable";

interface GatewayTokenClaims {
  sub: string;
  run: string;
  repo: string;
  scope: string;
  exp: number;
  iat?: number;
  iss: string;
  aud: string;
}

type GatewayTokenResult =
  | { ok: true; claims: GatewayTokenClaims }
  | { ok: false; reason: GatewayTokenRefusalReason };

interface VerifyGatewayTokenOptions {
  floorApiUrl: string;
  fetch?: typeof fetch;
  deadlineMs?: number;
}

type VerifyGatewayToken = (
  token: string,
  options: VerifyGatewayTokenOptions,
) => Promise<GatewayTokenResult>;

const BASE_NOW_MS = Date.parse("2026-11-26T00:00:00.000Z");
const BASE_NOW_SEC = Math.floor(BASE_NOW_MS / 1000);
const FLOOR_URL = "http://floor.internal:8080";
const FLOOR_KEY = generateKeyPairSync("ed25519");
const ROGUE_KEY = generateKeyPairSync("ed25519");
const RSA_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 });
const FLOOR_JWK = {
  ...FLOOR_KEY.publicKey.export({ format: "jwk" }),
  kid: "k1",
};

describe("verifyGatewayToken", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: BASE_NOW_MS, toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("accepts a compact EdDSA JWT signed by a floor key and refuses non-EdDSA algorithms, bad signatures, and unknown kids with signature", async () => {
    const verify = await loadVerifyGatewayToken();
    const jwks = createJwksFetch([FLOOR_JWK], "ok");
    const claims = baseClaims();
    const validJwt = signEdDsa(claims, FLOOR_KEY.privateKey, "k1");

    const outcomes = {
      valid: verifiedSummary(
        await verify(validJwt, { floorApiUrl: FLOOR_URL, fetch: jwks.fetch }),
      ),
      tampered: await verify(
        tamperPayload(validJwt, { ...claims, scope: "admin" }),
        { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
      ),
      rogue: await verify(signEdDsa(claims, ROGUE_KEY.privateKey, "k1"), {
        floorApiUrl: FLOOR_URL,
        fetch: jwks.fetch,
      }),
      unknownKid: await verify(
        signEdDsa(claims, FLOOR_KEY.privateKey, "unknown-kid"),
        { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
      ),
      algNone: await verify(algNoneJwt(claims, "k1"), {
        floorApiUrl: FLOOR_URL,
        fetch: jwks.fetch,
      }),
      algHs256: await verify(signHs256(claims, "k1"), {
        floorApiUrl: FLOOR_URL,
        fetch: jwks.fetch,
      }),
      algRs256: await verify(signRs256(claims, "k1"), {
        floorApiUrl: FLOOR_URL,
        fetch: jwks.fetch,
      }),
      malformed: await verify("not-a-jwt", {
        floorApiUrl: FLOOR_URL,
        fetch: jwks.fetch,
      }),
    };

    expect(outcomes).toEqual({
      valid: {
        ok: true,
        sub: "visit-1",
        run: "run-1",
        repo: "github.com/re-cinq/lore",
        scope: "context:read context:write",
        exp: BASE_NOW_SEC + 600,
        iss: FLOOR_URL,
        aud: "lore",
      },
      tampered: { ok: false, reason: "signature" },
      rogue: { ok: false, reason: "signature" },
      unknownKid: { ok: false, reason: "signature" },
      algNone: { ok: false, reason: "signature" },
      algHs256: { ok: false, reason: "signature" },
      algRs256: { ok: false, reason: "signature" },
      malformed: { ok: false, reason: "signature" },
    });
  });

  it("refuses a token whose iss is not FLOOR_API_URL with issuer and whose aud is not lore with audience", async () => {
    const verify = await loadVerifyGatewayToken();
    const jwks = createJwksFetch([FLOOR_JWK], "ok");
    const claims = baseClaims();

    const wrongIssuer = await verify(
      signEdDsa(
        { ...claims, iss: "https://other-floor.internal" },
        FLOOR_KEY.privateKey,
        "k1",
      ),
      { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
    );
    const omittedIssuer = await verify(
      signEdDsa(omitClaim(claims, "iss"), FLOOR_KEY.privateKey, "k1"),
      { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
    );
    const wrongAudience = await verify(
      signEdDsa(
        { ...claims, aud: "other-service" },
        FLOOR_KEY.privateKey,
        "k1",
      ),
      { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
    );
    const arrayAudience = await verify(
      signEdDsa({ ...claims, aud: ["lore"] }, FLOOR_KEY.privateKey, "k1"),
      { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
    );
    const omittedAudience = await verify(
      signEdDsa(omitClaim(claims, "aud"), FLOOR_KEY.privateKey, "k1"),
      { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
    );

    expect({
      wrongIssuer,
      omittedIssuer,
      wrongAudience,
      arrayAudience,
      omittedAudience,
    }).toEqual({
      wrongIssuer: { ok: false, reason: "issuer" },
      omittedIssuer: { ok: false, reason: "issuer" },
      wrongAudience: { ok: false, reason: "audience" },
      arrayAudience: { ok: false, reason: "audience" },
      omittedAudience: { ok: false, reason: "audience" },
    });
  });

  it("refuses an expired token beyond 30 seconds of clock skew with expired while accepting within 30 seconds", async () => {
    const verify = await loadVerifyGatewayToken();
    const jwks = createJwksFetch([FLOOR_JWK], "ok");
    const claims = baseClaims();

    const future = await verify(
      signEdDsa(
        { ...claims, exp: BASE_NOW_SEC + 60 },
        FLOOR_KEY.privateKey,
        "k1",
      ),
      { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
    );
    const withinSkew = await verify(
      signEdDsa(
        { ...claims, exp: BASE_NOW_SEC - 29 },
        FLOOR_KEY.privateKey,
        "k1",
      ),
      { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
    );
    const pastSkew = await verify(
      signEdDsa(
        { ...claims, exp: BASE_NOW_SEC - 31 },
        FLOOR_KEY.privateKey,
        "k1",
      ),
      { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
    );

    expect({
      futureOk: future.ok,
      withinSkewOk: withinSkew.ok,
      pastSkew,
    }).toEqual({
      futureOk: true,
      withinSkewOk: true,
      pastSkew: { ok: false, reason: "expired" },
    });
  });

  it("refuses a token lacking sub, run, repo, scope, or exp or carrying an empty scope with claims", async () => {
    const verify = await loadVerifyGatewayToken();
    const jwks = createJwksFetch([FLOOR_JWK], "ok");
    const claims = baseClaims();

    const results = {
      missingSub: await verify(
        signEdDsa(omitClaim(claims, "sub"), FLOOR_KEY.privateKey, "k1"),
        { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
      ),
      missingRun: await verify(
        signEdDsa(omitClaim(claims, "run"), FLOOR_KEY.privateKey, "k1"),
        { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
      ),
      missingRepo: await verify(
        signEdDsa(omitClaim(claims, "repo"), FLOOR_KEY.privateKey, "k1"),
        { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
      ),
      missingScope: await verify(
        signEdDsa(omitClaim(claims, "scope"), FLOOR_KEY.privateKey, "k1"),
        { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
      ),
      missingExp: await verify(
        signEdDsa(omitClaim(claims, "exp"), FLOOR_KEY.privateKey, "k1"),
        { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
      ),
      emptyScope: await verify(
        signEdDsa({ ...claims, scope: "" }, FLOOR_KEY.privateKey, "k1"),
        { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
      ),
      blankScope: await verify(
        signEdDsa({ ...claims, scope: "   " }, FLOOR_KEY.privateKey, "k1"),
        { floorApiUrl: FLOOR_URL, fetch: jwks.fetch },
      ),
    };

    expect(results).toEqual({
      missingSub: { ok: false, reason: "claims" },
      missingRun: { ok: false, reason: "claims" },
      missingRepo: { ok: false, reason: "claims" },
      missingScope: { ok: false, reason: "claims" },
      missingExp: { ok: false, reason: "claims" },
      emptyScope: { ok: false, reason: "claims" },
      blankScope: { ok: false, reason: "claims" },
    });
  });

  it("returns keys_unavailable when JWKS is unavailable and never exposes the raw token in refusal results or logs", async () => {
    const verify = await loadVerifyGatewayToken();
    const claims = baseClaims();
    const tokens = [
      signEdDsa(claims, ROGUE_KEY.privateKey, "k1"),
      signEdDsa(
        { ...claims, iss: "https://other-floor.internal" },
        FLOOR_KEY.privateKey,
        "k1",
      ),
      signEdDsa(
        { ...claims, aud: "other-service" },
        FLOOR_KEY.privateKey,
        "k1",
      ),
      signEdDsa(
        { ...claims, exp: BASE_NOW_SEC - 31 },
        FLOOR_KEY.privateKey,
        "k1",
      ),
      signEdDsa({ ...claims, scope: "" }, FLOOR_KEY.privateKey, "k1"),
      signEdDsa(claims, FLOOR_KEY.privateKey, "k1"),
    ];
    const okJwks = createJwksFetch([FLOOR_JWK], "ok");
    const logLines = spyConsoleLines();

    const results = [
      await verify(tokens[0], { floorApiUrl: FLOOR_URL, fetch: okJwks.fetch }),
      await verify(tokens[1], { floorApiUrl: FLOOR_URL, fetch: okJwks.fetch }),
      await verify(tokens[2], { floorApiUrl: FLOOR_URL, fetch: okJwks.fetch }),
      await verify(tokens[3], { floorApiUrl: FLOOR_URL, fetch: okJwks.fetch }),
      await verify(tokens[4], { floorApiUrl: FLOOR_URL, fetch: okJwks.fetch }),
      await verify(tokens[5], {
        floorApiUrl: FLOOR_URL,
        fetch: createJwksFetch([FLOOR_JWK], "error").fetch,
      }),
    ];

    expect({
      results,
      tokenInResult: containsAnyToken(
        results.map((r) => JSON.stringify(r)),
        tokens,
      ),
      tokenInLogs: containsAnyToken(logLines, tokens),
    }).toEqual({
      results: [
        { ok: false, reason: "signature" },
        { ok: false, reason: "issuer" },
        { ok: false, reason: "audience" },
        { ok: false, reason: "expired" },
        { ok: false, reason: "claims" },
        { ok: false, reason: "keys_unavailable" },
      ],
      tokenInResult: false,
      tokenInLogs: false,
    });
  });

  it("returns keys_unavailable when the key set does not answer within deadlineMs", async () => {
    const verify = await loadVerifyGatewayToken();
    const slowFloor = "http://slow-floor.internal:8080";
    const token = signEdDsa(
      { ...baseClaims(), iss: slowFloor },
      FLOOR_KEY.privateKey,
      "k1",
    );
    const neverAnswers = ((_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      })) as typeof fetch;

    const result = await verify(token, {
      floorApiUrl: slowFloor,
      fetch: neverAnswers,
      deadlineMs: 20,
    });

    expect(result).toEqual({ ok: false, reason: "keys_unavailable" });
  });
});

async function loadVerifyGatewayToken(): Promise<VerifyGatewayToken> {
  const mod = await import("./gateway-token.js");

  return mod.verifyGatewayToken;
}

function baseClaims(): Record<string, unknown> {
  return {
    iss: FLOOR_URL,
    aud: "lore",
    sub: "visit-1",
    run: "run-1",
    repo: "github.com/re-cinq/lore",
    scope: "context:read context:write",
    iat: BASE_NOW_SEC - 10,
    exp: BASE_NOW_SEC + 600,
  };
}

function omitClaim(
  claims: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const copy = { ...claims };

  delete copy[key];

  return copy;
}

function verifiedSummary(result: GatewayTokenResult) {
  if (!result.ok) {
    return { ok: false as const, reason: result.reason };
  }

  return {
    ok: true as const,
    sub: result.claims.sub,
    run: result.claims.run,
    repo: result.claims.repo,
    scope: result.claims.scope,
    exp: result.claims.exp,
    iss: result.claims.iss,
    aud: result.claims.aud,
  };
}

function signEdDsa(
  claims: Record<string, unknown>,
  privateKey: KeyObject,
  kid: string,
): string {
  const input = `${encodePart({ alg: "EdDSA", typ: "JWT", kid })}.${encodePart(claims)}`;
  const sig = cryptoSign(null, Buffer.from(input), privateKey).toString(
    "base64url",
  );

  return `${input}.${sig}`;
}

function algNoneJwt(claims: Record<string, unknown>, kid: string): string {
  return `${encodePart({ alg: "none", typ: "JWT", kid })}.${encodePart(claims)}.`;
}

function signHs256(claims: Record<string, unknown>, kid: string): string {
  const input = `${encodePart({ alg: "HS256", typ: "JWT", kid })}.${encodePart(claims)}`;
  const sig = createHmac("sha256", "shared-secret")
    .update(input)
    .digest("base64url");

  return `${input}.${sig}`;
}

function signRs256(claims: Record<string, unknown>, kid: string): string {
  const input = `${encodePart({ alg: "RS256", typ: "JWT", kid })}.${encodePart(claims)}`;
  const sig = createSign("RSA-SHA256")
    .update(input)
    .sign(RSA_KEY.privateKey)
    .toString("base64url");

  return `${input}.${sig}`;
}

function tamperPayload(
  jwt: string,
  nextClaims: Record<string, unknown>,
): string {
  const [header, , signature] = jwt.split(".");

  return `${header}.${encodePart(nextClaims)}.${signature}`;
}

function encodePart(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function createJwksFetch(
  keys: Record<string, unknown>[],
  mode: "ok" | "error",
): { fetch: typeof fetch } {
  const doFetch = (async () => {
    if (mode === "error") {
      return new Response("unavailable", { status: 503 });
    }

    return new Response(JSON.stringify({ keys }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  return { fetch: doFetch };
}

function spyConsoleLines(): string[] {
  const lines: string[] = [];
  const methods = ["log", "warn", "error", "info", "debug"] as const;

  for (const method of methods) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map((arg) => String(arg)).join(" "));
    });
  }

  return lines;
}

function containsAnyToken(haystacks: string[], tokens: string[]): boolean {
  return haystacks.some((text) =>
    tokens.some((token) => textMentionsToken(text, token)),
  );
}

function textMentionsToken(text: string, token: string): boolean {
  const signature = token.split(".")[2];

  if (text.includes(token)) {
    return true;
  }

  return Boolean(signature) && text.includes(signature);
}
