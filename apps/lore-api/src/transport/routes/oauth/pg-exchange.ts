// The gateway's token exchange on Postgres (ADR-057 section 3): a live access token issued for the gateway is traded for a lore-api token of the same person, stored as a hash in lore.oauth_exchanged beside the subject's hash. lore-api's bearer check serves it as the grant's row while the row still holds that subject.

import type { PgPool } from "@re-cinq/lore-shared";
import { hashToken } from "../../../work/tokens/mint-token.js";
import {
  EXCHANGE_TTL_MS,
  newAccessToken,
  type ExchangeGrant,
  type ExchangedToken,
} from "../../../work/oauth/grants.js";

const FIND_SUBJECT = `SELECT id, expires_at AS "expiresAt" FROM pipeline.api_tokens
  WHERE token_hash = $1 AND audience = $2 AND revoked_at IS NULL AND expires_at > now()`;
const SWEEP = `DELETE FROM lore.oauth_exchanged WHERE expires_at <= now()`;
const INSERT = `INSERT INTO lore.oauth_exchanged (exchanged_hash, token_id, subject_hash, expires_at)
  VALUES ($1, $2, $3, $4)`;

export async function exchangeSubject(
  db: PgPool,
  { subjectToken, audience }: ExchangeGrant,
): Promise<ExchangedToken | "invalid_grant"> {
  const subjectHash = hashToken(subjectToken);
  const subject = await liveSubject(db, subjectHash, audience);

  return subject ? issue(db, subject, subjectHash) : "invalid_grant";
}

interface Subject {
  id: string;
  expiresAt: Date;
}

async function liveSubject(
  db: PgPool,
  subjectHash: string,
  audience: string,
): Promise<Subject | undefined> {
  const { rows } = await db.query<Subject>(FIND_SUBJECT, [
    subjectHash,
    audience,
  ]);

  return rows[0];
}

async function issue(
  db: PgPool,
  { id, expiresAt: subjectEnds }: Subject,
  subjectHash: string,
): Promise<ExchangedToken> {
  const now = Date.now();
  const expiresAt = Math.min(now + EXCHANGE_TTL_MS, subjectEnds.getTime());
  const accessToken = newAccessToken();

  await db.query(SWEEP);
  await db.query(INSERT, [
    hashToken(accessToken),
    id,
    subjectHash,
    new Date(expiresAt),
  ]);

  return { accessToken, expiresIn: Math.floor((expiresAt - now) / 1000) };
}
