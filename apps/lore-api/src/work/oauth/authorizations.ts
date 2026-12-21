// The sign-ins a client of the MCP gateway starts (ADR-057 section 5): opened when the consent page is shown, approved by the person, then bound to a one-time code when GitHub brings them back. Only hashes of the request id and of the code are stored.

import { createHash, randomBytes } from "node:crypto";

/** What a client asked for, checked before the consent page is shown. */
export interface AuthorizationRequest {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  resource: string;
  clientState: string | null;
}

/** A request lives ten minutes from the consent page; its code one minute from GitHub's return. */
export const REQUEST_TTL_MS = 10 * 60 * 1000;
export const CODE_TTL_MS = 60 * 1000;

export interface OAuthAuthorizations {
  /** Stores the request and answers the raw id the consent page and the browser cookie carry. */
  open(request: AuthorizationRequest): Promise<string>;
  /** Marks an open, unapproved request approved; undefined when there is none. */
  approve(requestId: string): Promise<AuthorizationRequest | undefined>;
  /** Deletes an open, unapproved request the person declined; undefined when there is none. */
  decline(requestId: string): Promise<AuthorizationRequest | undefined>;
  /** Binds an approved request to the hash of its one-time code, once; undefined when it cannot be. */
  bindCode(
    requestId: string,
    code: string,
  ): Promise<AuthorizationRequest | undefined>;
  /** Deletes the request a one-time code was bound to, once and within the code's minute; undefined when there is none. */
  takeCode(code: string): Promise<AuthorizationRequest | undefined>;
  /** Deletes an approved request whose sign-in failed; undefined when there is none. */
  drop(requestId: string): Promise<AuthorizationRequest | undefined>;
}

export const hashOf = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export const newSecret = (): string => randomBytes(32).toString("base64url");

interface Db {
  query: <R>(sql: string, params: unknown[]) => Promise<{ rows: R[] }>;
}

const RETURNING = `RETURNING client_id AS "clientId", redirect_uri AS "redirectUri",
  code_challenge AS "codeChallenge", resource, client_state AS "clientState"`;
const OPEN = `INSERT INTO lore.oauth_authorizations
  (request_hash, client_id, redirect_uri, code_challenge, resource, client_state, expires_at)
  VALUES ($1, $2, $3, $4, $5, $6, now() + interval '10 minutes')`;
// A request whose ten minutes are over goes, unless a code was bound to it and that code's minute is still running.
const SWEEP = `DELETE FROM lore.oauth_authorizations
  WHERE expires_at <= now() AND (code_expires_at IS NULL OR code_expires_at <= now())`;
const LIVE = "request_hash = $1 AND expires_at > now()";
const APPROVE = `UPDATE lore.oauth_authorizations SET approved_at = now()
  WHERE ${LIVE} AND approved_at IS NULL ${RETURNING}`;
const DECLINE = `DELETE FROM lore.oauth_authorizations
  WHERE ${LIVE} AND approved_at IS NULL ${RETURNING}`;
const BIND = `UPDATE lore.oauth_authorizations
  SET code_hash = $2, code_expires_at = now() + interval '1 minute'
  WHERE ${LIVE} AND approved_at IS NOT NULL AND code_hash IS NULL ${RETURNING}`;
const TAKE_CODE = `DELETE FROM lore.oauth_authorizations
  WHERE code_hash = $1 AND code_expires_at > now() ${RETURNING}`;
const DROP = `DELETE FROM lore.oauth_authorizations
  WHERE ${LIVE} AND approved_at IS NOT NULL AND code_hash IS NULL ${RETURNING}`;

/** The store on lore.oauth_authorizations. */
export function pgOAuthAuthorizations(db: () => Db): OAuthAuthorizations {
  const one = async (sql: string, params: unknown[]) =>
    (await db().query<AuthorizationRequest>(sql, params)).rows[0];

  return {
    async open(request) {
      const requestId = newSecret();

      await db().query(SWEEP, []);
      await db().query(OPEN, [hashOf(requestId), ...requestValues(request)]);

      return requestId;
    },
    approve: (requestId) => one(APPROVE, [hashOf(requestId)]),
    decline: (requestId) => one(DECLINE, [hashOf(requestId)]),
    bindCode: (requestId, code) => one(BIND, [hashOf(requestId), hashOf(code)]),
    takeCode: (code) => one(TAKE_CODE, [hashOf(code)]),
    drop: (requestId) => one(DROP, [hashOf(requestId)]),
  };
}

function requestValues(request: AuthorizationRequest): unknown[] {
  return [
    request.clientId,
    request.redirectUri,
    request.codeChallenge,
    request.resource,
    request.clientState,
  ];
}
