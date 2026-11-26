// Verifies gateway tokens (specs/visit-gateway-token FR-027 to FR-033, FR-043).

import { createPublicKey, verify } from "node:crypto";
import { findGatewayKey, type GatewayJwk } from "./gateway-jwks.js";

export type GatewayTokenRefusalReason =
  | "signature"
  | "issuer"
  | "audience"
  | "expired"
  | "claims"
  | "visit_ended"
  | "keys_unavailable";

export interface GatewayTokenClaims {
  sub: string;
  run: string;
  repo: string;
  scope: string;
  exp: number;
  iat?: number;
  iss: string;
  aud: string;
}

export type GatewayTokenResult =
  | { ok: true; claims: GatewayTokenClaims }
  | { ok: false; reason: GatewayTokenRefusalReason };

export interface VerifyGatewayTokenOptions {
  floorApiUrl: string;
  fetch?: typeof fetch;
  deadlineMs?: number;
}

export async function verifyGatewayToken(
  token: string,
  options: VerifyGatewayTokenOptions,
): Promise<GatewayTokenResult> {
  const parts = token.split(".");
  const header = edDsaHeader(parts);

  if (!header) {
    return refuse("signature");
  }

  const keyLookup = await lookupGatewayKey(header["kid"], options);

  if (!keyLookup.ok) {
    return refuse("keys_unavailable");
  }

  if (!keyLookup.jwk || !signatureMatches(parts, keyLookup.jwk)) {
    return refuse("signature");
  }

  return checkClaims(parseJson(parts[1]), options.floorApiUrl);
}

function edDsaHeader(parts: string[]): Record<string, unknown> | undefined {
  const header = parts.length === 3 ? parseJson(parts[0]) : undefined;

  return header?.["alg"] === "EdDSA" ? header : undefined;
}

type KeyLookup = { ok: true; jwk: GatewayJwk | undefined } | { ok: false };

async function lookupGatewayKey(
  kid: unknown,
  options: VerifyGatewayTokenOptions,
): Promise<KeyLookup> {
  try {
    const jwk = await findGatewayKey(
      options.floorApiUrl,
      kid,
      options.fetch,
      options.deadlineMs,
    );

    return { ok: true, jwk };
  } catch {
    return { ok: false };
  }
}

const SKEW_SECONDS = 30;
const STRING_CLAIMS = ["sub", "run", "repo", "scope"] as const;

function checkClaims(
  claims: Record<string, unknown> | undefined,
  floorApiUrl: string,
): GatewayTokenResult {
  if (!claims || !hasRequiredClaims(claims)) {
    return refuse("claims");
  }

  const typed = claims as unknown as GatewayTokenClaims;

  if (typed.iss !== floorApiUrl) {
    return refuse("issuer");
  }

  if (typed.aud !== "lore") {
    return refuse("audience");
  }

  return typed.exp + SKEW_SECONDS < Date.now() / 1000
    ? refuse("expired")
    : { ok: true, claims: typed };
}

function hasRequiredClaims(claims: Record<string, unknown>): boolean {
  const strings = STRING_CLAIMS.every(
    (name) => typeof claims[name] === "string",
  );
  const scope = claims["scope"];

  return (
    strings && typeof claims["exp"] === "number" && String(scope).trim() !== ""
  );
}

function signatureMatches(parts: string[], jwk: GatewayJwk): boolean {
  try {
    const key = createPublicKey({ key: jwk, format: "jwk" });

    return verify(
      null,
      Buffer.from(`${parts[0]}.${parts[1]}`),
      key,
      Buffer.from(parts[2] ?? "", "base64url"),
    );
  } catch {
    return false;
  }
}

function parseJson(
  part: string | undefined,
): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(
      Buffer.from(part ?? "", "base64url").toString("utf8"),
    );

    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function refuse(reason: GatewayTokenRefusalReason): GatewayTokenResult {
  return { ok: false, reason };
}
