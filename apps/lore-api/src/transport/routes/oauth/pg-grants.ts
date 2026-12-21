// The grants of the MCP gateway's clients on Postgres (ADR-057 section 2). A grant is one user row in pipeline.api_tokens, minted like a web UI session and marked with the gateway's address as its audience; a refresh replaces the row's token hash and expiry, so the person's stored GitHub token pair stays with it. lore.oauth_grants holds the live refresh token's hash, lore.oauth_refresh_spent every one used before.

import type { Pool } from "pg";
import { runInTransaction, type PgPool } from "@re-cinq/lore-shared";
import type { UserGrant } from "@re-cinq/lore-shared/models/login-handoff.js";
import { exchangeSubject } from "./pg-exchange.js";
import { generationOf, lockPerson } from "../../../work/auth/person-access.js";
import { hashToken, mintApiToken } from "../../../work/tokens/mint-token.js";
import { hashOf, newSecret } from "../../../work/oauth/authorizations.js";
import {
  accessExpiry,
  issued,
  newAccessToken,
  type GrantOutcome,
  type OAuthGrants,
  type RefreshGrant,
  type StartGrant,
} from "../../../work/oauth/grants.js";
import {
  sessionLength,
  sessionToken,
  storeSealedTokens,
} from "../auth/redeem.js";

const MARK_AUDIENCE = `UPDATE pipeline.api_tokens SET audience = $2, oauth_client_id = $3 WHERE id = $1`;
const SWEEP_ENDED = `DELETE FROM lore.oauth_grants WHERE ends_at <= now()`;
const INSERT_GRANT = `INSERT INTO lore.oauth_grants (token_id, client_id, refresh_hash, ends_at) VALUES ($1, $2, $3, $4)`;

export function pgOAuthGrants(db: () => Pool): OAuthGrants {
  return {
    start: (input) => runInTransaction(db(), (tx) => startGrant(tx, input)),
    refresh: (input) => runInTransaction(db(), (tx) => refreshGrant(tx, input)),
    exchange: (input) => exchangeSubject(db(), input),
  };
}

/** Under the person's lock, a sign-in that began before the person was removed opens no grant, as a web UI sign-in opens no session (FR-395). */
async function startGrant(
  tx: PgPool,
  input: StartGrant,
): Promise<GrantOutcome> {
  const { grant, generation } = input.signedIn;

  if (!grant?.githubId) {
    return "invalid_grant";
  }
  await lockPerson(tx, grant.githubId);

  if (generation !== (await generationOf(tx, grant.githubId))) {
    return "invalid_grant";
  }

  return openGrant(tx, input, Date.now() + (await sessionLength(tx)));
}

async function openGrant(
  tx: PgPool,
  input: StartGrant,
  endsAt: number,
): Promise<GrantOutcome> {
  const now = Date.now();
  const expiresAt = accessExpiry(now, endsAt);
  const minted = await mintGrantSession(tx, input, new Date(expiresAt));
  const refreshToken = newSecret();
  const { clientId } = input;

  await insertGrant(tx, {
    tokenId: minted.row.id,
    clientId,
    refreshToken,
    endsAt,
  });

  return issued(minted.token, refreshToken, expiresAt - now);
}

/** The person's session row, minted as the web UI's is, marked for the gateway and holding their GitHub pair. */
async function mintGrantSession(
  tx: PgPool,
  { signedIn, clientId, audience }: StartGrant,
  expiresAt: Date,
) {
  const grant = signedIn.grant as UserGrant;
  const session = sessionToken(grant, signedIn.generation, expiresAt);
  const name = `mcp session ${grant.login}`;
  const minted = await mintApiToken(tx, { ...session, name });

  await tx.query(MARK_AUDIENCE, [minted.row.id, audience, clientId]);
  await storeSealedTokens(tx, minted.row.id, signedIn);

  return minted;
}

interface NewGrant {
  tokenId: string;
  clientId: string;
  refreshToken: string;
  endsAt: number;
}

async function insertGrant(
  tx: PgPool,
  { tokenId, clientId, refreshToken, endsAt }: NewGrant,
): Promise<void> {
  await tx.query(SWEEP_ENDED);
  await tx.query(INSERT_GRANT, [
    tokenId,
    clientId,
    hashOf(refreshToken),
    new Date(endsAt),
  ]);
}

interface GrantRow {
  grantId: string;
  tokenId: string;
  clientId: string;
  endsAt: Date;
  audience: string | null;
  revoked: boolean;
}

const FIND_GRANT = `SELECT g.grant_id AS "grantId", g.token_id AS "tokenId", g.client_id AS "clientId",
    g.ends_at AS "endsAt", t.audience, t.revoked_at IS NOT NULL AS revoked
  FROM lore.oauth_grants g JOIN pipeline.api_tokens t ON t.id = g.token_id
  WHERE g.refresh_hash = $1 FOR UPDATE OF g`;
const FIND_SPENT = `SELECT grant_id AS "grantId" FROM lore.oauth_refresh_spent WHERE refresh_hash = $1`;

async function refreshGrant(
  tx: PgPool,
  input: RefreshGrant,
): Promise<GrantOutcome> {
  const refreshHash = hashOf(input.refreshToken);
  const { rows } = await tx.query<GrantRow>(FIND_GRANT, [refreshHash]);

  return rows[0]
    ? refreshLive(tx, rows[0], input)
    : refuseSpent(tx, refreshHash);
}

/** A refresh token seen before ends its grant: every token of that sign-in stops working (ADR-057 section 2). */
async function refuseSpent(
  tx: PgPool,
  refreshHash: string,
): Promise<GrantOutcome> {
  const { rows } = await tx.query<{ grantId: string }>(FIND_SPENT, [
    refreshHash,
  ]);

  if (rows[0]) {
    await endGrant(tx, rows[0].grantId);
  }

  return "invalid_grant";
}

async function refreshLive(
  tx: PgPool,
  row: GrantRow,
  input: RefreshGrant,
): Promise<GrantOutcome> {
  if (row.clientId !== input.clientId) {
    return "invalid_grant";
  }

  if (row.revoked || row.endsAt.getTime() <= Date.now()) {
    await endGrant(tx, row.grantId);

    return "invalid_grant";
  }

  return row.audience === input.audience
    ? rotate(tx, row, hashOf(input.refreshToken))
    : "invalid_target";
}

const ROTATE_TOKEN = `UPDATE pipeline.api_tokens SET token_hash = $2, expires_at = $3 WHERE id = $1`;
const SPEND = `INSERT INTO lore.oauth_refresh_spent (refresh_hash, grant_id) VALUES ($1, $2)`;
const ROTATE_REFRESH = `UPDATE lore.oauth_grants SET refresh_hash = $2 WHERE grant_id = $1`;

async function rotate(
  tx: PgPool,
  row: GrantRow,
  spentHash: string,
): Promise<GrantOutcome> {
  const now = Date.now();
  const expiresAt = accessExpiry(now, row.endsAt.getTime());
  const accessToken = newAccessToken();
  const refreshToken = newSecret();

  await tx.query(ROTATE_TOKEN, [
    row.tokenId,
    hashToken(accessToken),
    new Date(expiresAt),
  ]);
  await tx.query(SPEND, [spentHash, row.grantId]);
  await tx.query(ROTATE_REFRESH, [row.grantId, hashOf(refreshToken)]);

  return issued(accessToken, refreshToken, expiresAt - now);
}

const REVOKE_TOKEN = `UPDATE pipeline.api_tokens SET revoked_at = now()
  WHERE id = (SELECT token_id FROM lore.oauth_grants WHERE grant_id = $1) AND revoked_at IS NULL`;
const DELETE_GRANT = `DELETE FROM lore.oauth_grants WHERE grant_id = $1`;

// The grant row first, as a refresh takes it, then the token row: two transactions that take them in one order cannot deadlock, so a reuse always ends the grant (FR-031).
const LOCK_GRANT = `SELECT 1 FROM lore.oauth_grants WHERE grant_id = $1 FOR UPDATE`;

async function endGrant(tx: PgPool, grantId: string): Promise<void> {
  await tx.query(LOCK_GRANT, [grantId]);
  await tx.query(REVOKE_TOKEN, [grantId]);
  await tx.query(DELETE_GRANT, [grantId]);
}
