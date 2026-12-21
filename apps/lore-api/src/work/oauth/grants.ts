// What a client of the MCP gateway holds after a person signed in (ADR-057 section 2): an access token that lives one hour and a refresh token that lives as long as the sign-in, replaced on every use. A refresh token used a second time ends the grant.

import { randomBytes } from "node:crypto";
import type { HandoffContent } from "../auth/login-handoffs.js";

/** An access token lives one hour, and never past the end of its sign-in. */
export const ACCESS_TTL_MS = 60 * 60 * 1000;

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  /** Seconds until the access token expires. */
  expiresIn: number;
}

/** The OAuth error a token request is refused with (RFC 6749 section 5.2, RFC 8707 section 2). */
export type GrantRefusal = "invalid_grant" | "invalid_target";

export type GrantOutcome = IssuedTokens | GrantRefusal;

export interface StartGrant {
  signedIn: HandoffContent;
  clientId: string;
  audience: string;
}

export interface RefreshGrant {
  refreshToken: string;
  clientId: string;
  audience: string;
}

export interface ExchangeGrant {
  subjectToken: string;
  audience: string;
}

/** The token lore-api gives the gateway for a person: 15 minutes, never past the subject (ADR-057 section 3). */
export interface ExchangedToken {
  accessToken: string;
  expiresIn: number;
}

export const EXCHANGE_TTL_MS = 15 * 60 * 1000;

export interface OAuthGrants {
  /** Opens a grant for the person a one-time code was issued for. */
  start(input: StartGrant): Promise<GrantOutcome>;
  /** Replaces both tokens of a live grant; a spent refresh token ends the grant. */
  refresh(input: RefreshGrant): Promise<GrantOutcome>;
  /** Trades a live access token issued for the audience for a lore-api token of the same person. */
  exchange(input: ExchangeGrant): Promise<ExchangedToken | "invalid_grant">;
}

export const isRefusal = (outcome: GrantOutcome): outcome is GrantRefusal =>
  typeof outcome === "string";

/** A bearer in the form every Lore token has. */
export const newAccessToken = (): string =>
  `lore_${randomBytes(32).toString("hex")}`;

/** When an access token issued at `now` expires: an hour on, or the end of the sign-in if that is sooner. */
export function accessExpiry(now: number, endsAt: number): number {
  return Math.min(now + ACCESS_TTL_MS, endsAt);
}

export function issued(
  accessToken: string,
  refreshToken: string,
  lifeMs: number,
): IssuedTokens {
  return { accessToken, refreshToken, expiresIn: Math.floor(lifeMs / 1000) };
}
